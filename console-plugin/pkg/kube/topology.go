package kube

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"sort"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"gopkg.in/yaml.v3"
)

// DRA-aware topology management (Phase C): the plugin's job shifts from
// pre-carving MIG to capability declaration — multi-pool topology with merge
// semantics, per-pool backends, and per-pool MIG capability overrides.
//
// The contract is the operator's ClusterConfig schema
// (fake-gpu-operator internal/common/topology/types.go): nodePools entries
// carry a gpu: {backend, profile, overrides} block; overrides deep-merge onto
// the gpu-profile-<profile> ConfigMap, with per-device overrides merging by
// their `index` field (profile.Merge / mergeDevicesByIndex).
//
// The clobber-war fix: every pool this plugin writes is stamped with a
// managedBy marker. Deploy upserts requested pools, deletes previously-
// managed pools that dropped out of the request, and passes unmarked pools
// (chart/GitOps-owned) through untouched — the plugin can never again
// replace the whole topology document.

const (
	TopologyCMName = "topology"
	TopologyCMKey  = "topology.yml"

	NodePoolLabelKey = "run.ai/simulated-gpu-node-pool"

	// BackendFake is the legacy device-plugin path (extended resources).
	BackendFake = "fake"
	// BackendMock is the nvml-mock + real DRA driver path.
	BackendMock = "mock"

	poolManagedByKey = "managedBy"
	poolManagerValue = "gpu-config-plugin"
)

// PoolSpec declares one node pool in the v2 multi-pool DeployRequest.
type PoolSpec struct {
	Name    string `json:"name"`
	Backend string `json:"backend"` // BackendFake | BackendMock
	Profile string `json:"profile"` // gpu-profile-<profile> ConfigMap
	// MigEnabled declares the pool's boards MIG-capable (mode on). The carve
	// surface itself comes from the chart-managed mig-profiles-<profile>
	// partition table — the plugin declares capability, not geometry.
	MigEnabled bool `json:"migEnabled"`
	// MigDeviceDisabled lists board indices forced MIG-off (the mixed-node
	// shape: per-device overrides that beat the pool default per-field).
	MigDeviceDisabled []int    `json:"migDeviceDisabled,omitempty"`
	Nodes             []string `json:"nodes"` // nodes labeled into this pool
	// Unassign lists nodes explicitly removed from any plugin-managed pool.
	// Absent nodes are untouched — labeling is explicit-action-only, the
	// same anti-clobber rule the topology merge follows.
	Unassign []string `json:"unassign,omitempty"`
}

// deployV2 executes the multi-pool DRA-aware deploy flow. Kueue provisioning
// is deliberately absent: GitOps (kueue-queues.yaml) and the booking app
// (reservation sync + booker self-heal) own those objects now.
func (c *Client) deployV2(ctx context.Context, req *DeployRequest) *DeployResult {
	result := &DeployResult{}

	result.Steps = append(result.Steps, c.persistSelection(ctx, req))
	result.Steps = append(result.Steps, c.updateTopologyV2(ctx, req.Pools, req.DeletePools))
	result.Steps = append(result.Steps, c.labelNodesV2(ctx, req.Pools, req.DeletePools))
	result.Steps = append(result.Steps, c.restartWorkloads(ctx))

	return result
}

func (c *Client) updateTopologyV2(ctx context.Context, pools []PoolSpec, deletePools []string) StepResult {
	cm, err := c.clientset.CoreV1().ConfigMaps(c.namespace).Get(ctx, TopologyCMName, metav1.GetOptions{})
	if err != nil && !apierrors.IsNotFound(err) {
		slog.Error("get topology failed", "error", err)
		return StepResult{Step: "topology", Status: "error", Message: err.Error()}
	}

	var live []byte
	if cm != nil {
		live = []byte(cm.Data[TopologyCMKey])
	}

	merged, deleted, err := MergeTopology(live, pools, deletePools)
	if err != nil {
		slog.Error("topology merge failed", "error", err)
		return StepResult{Step: "topology", Status: "error", Message: err.Error()}
	}

	if cm == nil {
		cm = &corev1.ConfigMap{
			ObjectMeta: metav1.ObjectMeta{Name: TopologyCMName, Namespace: c.namespace},
			Data:       map[string]string{TopologyCMKey: merged},
		}
		_, err = c.clientset.CoreV1().ConfigMaps(c.namespace).Create(ctx, cm, metav1.CreateOptions{})
	} else {
		cm.Data[TopologyCMKey] = merged
		_, err = c.clientset.CoreV1().ConfigMaps(c.namespace).Update(ctx, cm, metav1.UpdateOptions{})
	}
	if err != nil {
		slog.Error("update topology failed", "error", err)
		return StepResult{Step: "topology", Status: "error", Message: err.Error()}
	}

	msg := fmt.Sprintf("%d pool(s) merged", len(pools))
	if deleted > 0 {
		msg += fmt.Sprintf(", %d removed", deleted)
	}
	return StepResult{Step: "topology", Status: "ok", Message: msg}
}

// MergeTopology merges the requested pools into the live topology document
// (pure function — the unit tests own the semantics). Deletion is explicit:
// only pools named in deletePools that carry the plugin's marker are
// removed — a deploy that merely omits a managed pool NEVER deletes it
// (the anti-clobber rule: no implicit deletes), and unmarked
// (chart/GitOps-owned) pools are always passed through untouched. Returns
// the merged document and the number of pools actually deleted.
func MergeTopology(live []byte, pools []PoolSpec, deletePools []string) (string, int, error) {
	doc := map[string]interface{}{}
	if strings.TrimSpace(string(live)) != "" {
		if err := yaml.Unmarshal(live, &doc); err != nil {
			return "", 0, fmt.Errorf("parsing live topology: %w", err)
		}
	}

	nodePools, _ := doc["nodePools"].(map[string]interface{})
	if nodePools == nil {
		nodePools = map[string]interface{}{}
	}

	// Convert legacy flat pools so the merged document is uniformly
	// new-format: the operator treats ANY gpu: block as the new-format
	// marker, so a mixed document would drop legacy pools' fields on parse.
	for name, raw := range nodePools {
		pm, ok := raw.(map[string]interface{})
		if !ok {
			continue
		}
		if _, isLegacy := pm["gpuProduct"]; isLegacy {
			nodePools[name] = convertLegacyPool(pm)
		}
	}

	deleted := 0
	for _, name := range deletePools {
		raw, ok := nodePools[name]
		if !ok {
			continue
		}
		if pm, ok := raw.(map[string]interface{}); ok && pm[poolManagedByKey] == poolManagerValue {
			delete(nodePools, name)
			deleted++
		}
	}

	for _, spec := range pools {
		if spec.Name == "" {
			return "", 0, fmt.Errorf("pool name is required")
		}
		if spec.Backend != BackendFake && spec.Backend != BackendMock {
			return "", 0, fmt.Errorf("pool %q: backend must be %q or %q", spec.Name, BackendFake, BackendMock)
		}
		if spec.Profile == "" {
			return "", 0, fmt.Errorf("pool %q: profile is required", spec.Name)
		}
		nodePools[spec.Name] = managedPool(spec)
	}

	doc["nodePools"] = nodePools
	if _, ok := doc["nodePoolLabelKey"]; !ok {
		doc["nodePoolLabelKey"] = NodePoolLabelKey
	}

	out, err := yaml.Marshal(doc)
	if err != nil {
		return "", 0, fmt.Errorf("serializing merged topology: %w", err)
	}
	return string(out), deleted, nil
}

// managedPool builds a new-schema pool with the plugin's ownership marker.
func managedPool(spec PoolSpec) map[string]interface{} {
	gpu := map[string]interface{}{
		"backend": spec.Backend,
		"profile": spec.Profile,
	}

	overrides := map[string]interface{}{}
	if spec.MigEnabled {
		overrides["device_defaults"] = map[string]interface{}{
			"mig": map[string]interface{}{
				"mode_current": "enabled",
				"mode_pending": "enabled",
			},
		}
	}
	if len(spec.MigDeviceDisabled) > 0 {
		// List-of-maps keyed by the `index` field — the shape
		// profile.mergeDevicesByIndex deep-merges by board coordinate.
		disabled := make([]int, len(spec.MigDeviceDisabled))
		copy(disabled, spec.MigDeviceDisabled)
		sort.Ints(disabled)
		devices := make([]interface{}, 0, len(disabled))
		for _, idx := range disabled {
			devices = append(devices, map[string]interface{}{
				"index": idx,
				"mig": map[string]interface{}{
					"mode_current": "disabled",
					"mode_pending": "disabled",
				},
			})
		}
		overrides["devices"] = devices
	}
	if len(overrides) > 0 {
		gpu["overrides"] = overrides
	}

	return map[string]interface{}{
		"gpu":             gpu,
		poolManagedByKey:  poolManagerValue,
	}
}

// convertLegacyPool mirrors the operator's normalizeNodePool: flat
// gpuProduct/gpuCount/gpuMemory fields become the new gpu block with a fake
// backend and explicit device_defaults/devices overrides.
func convertLegacyPool(pm map[string]interface{}) map[string]interface{} {
	product, _ := pm["gpuProduct"].(string)
	count := mapInt(pm["gpuCount"])
	memory := mapInt(pm["gpuMemory"])

	deviceDefaults := map[string]interface{}{
		"name":   product,
		"memory": map[string]interface{}{"total_bytes": int64(memory) * 1024 * 1024},
	}
	devices := make([]interface{}, count)
	for i := range devices {
		devices[i] = map[string]interface{}{}
	}
	pool := map[string]interface{}{
		"gpu": map[string]interface{}{
			"backend": BackendFake,
			"overrides": map[string]interface{}{
				"device_defaults": deviceDefaults,
				"devices":         devices,
			},
		},
	}
	if numa, ok := pm["numa"]; ok {
		pool["numa"] = numa
	}
	if od, ok := pm["otherDevices"].([]interface{}); ok && len(od) > 0 {
		resources := make([]interface{}, 0, len(od))
		for _, d := range od {
			dm, ok := d.(map[string]interface{})
			if !ok {
				continue
			}
			name, _ := dm["name"].(string)
			resources = append(resources, map[string]int{name: mapInt(dm["count"])})
		}
		if len(resources) > 0 {
			pool["resources"] = resources
		}
	}
	return pool
}

func mapInt(v interface{}) int {
	switch n := v.(type) {
	case int:
		return n
	case int64:
		return int(n)
	case float64:
		return int(n)
	}
	return 0
}

// labelNodesV2 assigns nodes to pools with explicit-action-only semantics
// (the anti-clobber rule applied to labels): nodes assigned in the request
// are patched to their pool, nodes listed in Unassign are unlabeled, nodes
// of explicitly deleted pools are unlabeled — everything else is untouched.
// A deploy that omits a pool never relabels that pool's nodes. Mock pools
// take their MIG capability from the topology overrides, never from the
// legacy run.ai/mig.config annotation.
func (c *Client) labelNodesV2(ctx context.Context, pools []PoolSpec, deletePools []string) StepResult {
	nodes, err := c.clientset.CoreV1().Nodes().List(ctx, metav1.ListOptions{
		LabelSelector: "node-role.kubernetes.io/worker",
	})
	if err != nil {
		slog.Error("list nodes failed", "error", err)
		return StepResult{Step: "label-nodes", Status: "error", Message: err.Error()}
	}

	assignment := map[string]string{} // node → pool (explicit assignments)
	unassign := map[string]bool{}     // nodes explicitly removed from pools
	for _, pool := range pools {
		for _, node := range pool.Nodes {
			assignment[node] = pool.Name
			delete(unassign, node)
		}
		for _, node := range pool.Unassign {
			unassign[node] = true
			delete(assignment, node)
		}
	}
	deletedPools := map[string]bool{}
	for _, name := range deletePools {
		deletedPools[name] = true
	}

	var errors []string
	patched := 0
	for _, node := range nodes.Items {
		current := node.Labels[NodePoolLabelKey]
		desired, assigned := assignment[node.Name]
		switch {
		case assigned && current != desired:
			if err := c.patchNodePoolLabel(ctx, node.Name, desired); err != nil {
				errors = append(errors, fmt.Sprintf("%s: %v", node.Name, err))
				continue
			}
			patched++
		case unassign[node.Name] && current != "":
			if err := c.patchNodePoolLabel(ctx, node.Name, ""); err != nil {
				errors = append(errors, fmt.Sprintf("%s: %v", node.Name, err))
				continue
			}
			patched++
		case deletedPools[current]:
			// The pool this node serves was explicitly removed.
			if err := c.patchNodePoolLabel(ctx, node.Name, ""); err != nil {
				errors = append(errors, fmt.Sprintf("%s: %v", node.Name, err))
				continue
			}
			patched++
		}
	}
	if len(errors) > 0 {
		return StepResult{Step: "label-nodes", Status: "error", Message: strings.Join(errors, "; ")}
	}
	return StepResult{Step: "label-nodes", Status: "ok", Message: fmt.Sprintf("%d node(s) relabeled", patched)}
}

func (c *Client) patchNodePoolLabel(ctx context.Context, nodeName, pool string) error {
	labels := map[string]interface{}{NodePoolLabelKey: nil}
	if pool != "" {
		labels[NodePoolLabelKey] = pool
	}
	payload, err := json.Marshal(map[string]interface{}{"metadata": map[string]interface{}{"labels": labels}})
	if err != nil {
		return err
	}
	_, err = c.clientset.CoreV1().Nodes().Patch(ctx, nodeName, types.StrategicMergePatchType, payload, metav1.PatchOptions{})
	return err
}

// StartTopologySelfHeal re-merges the persisted deploy's pools into the
// topology ConfigMap whenever something else rewrites it. The ArgoCD
// ignoreDifferences on the CM data protects against selfHeal, but an
// EXPLICIT sync (any other manifest change in the fake-gpu-operator app)
// still applies the chart's CM — and the whole topology document lives
// under one data key, so the apply flattens the plugin's runtime pools
// (live finding 2026-11-26: driver-affinity sync wiped h100; the
// status-updater then pruned the pool's mock resources). Convergent
// ownership: chart self-heals the baseline, the plugin self-heals its
// marker pools — each writer owns its fields, no war. The status-updater
// is event-driven on the CM, so restoring the document rebuilds the mock
// chain; no workload restarts needed here.
func (c *Client) StartTopologySelfHeal(ctx context.Context) {
	ticker := time.NewTicker(30 * time.Second)
	go func() {
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if err := c.selfHealTopology(ctx); err != nil {
					slog.Error("topology self-heal failed", "error", err)
				}
			}
		}
	}()
}

func (c *Client) selfHealTopology(ctx context.Context) error {
	// Only the v2 flow's pools are plugin-managed.
	req, err := c.GetCurrentConfig(ctx)
	if err != nil {
		return fmt.Errorf("loading persisted config: %w", err)
	}
	if req == nil || req.Version < 2 || len(req.Pools) == 0 {
		return nil
	}

	cm, err := c.clientset.CoreV1().ConfigMaps(c.namespace).Get(ctx, TopologyCMName, metav1.GetOptions{})
	if err != nil {
		if apierrors.IsNotFound(err) {
			return nil
		}
		return fmt.Errorf("reading topology CM: %w", err)
	}
	live := []byte(cm.Data[TopologyCMKey])

	merged, _, err := MergeTopology(live, req.Pools, nil)
	if err != nil {
		return fmt.Errorf("merging persisted pools: %w", err)
	}
	if strings.TrimSpace(merged) == strings.TrimSpace(string(live)) {
		return nil // already converged — no write
	}

	cm.Data[TopologyCMKey] = merged
	if _, err := c.clientset.CoreV1().ConfigMaps(c.namespace).Update(ctx, cm, metav1.UpdateOptions{}); err != nil {
		return fmt.Errorf("updating topology CM: %w", err)
	}
	slog.Info("topology self-healed: re-merged plugin-managed pools",
		"pools", poolNames(req.Pools))
	return nil
}

func poolNames(pools []PoolSpec) string {
	names := make([]string, len(pools))
	for i, p := range pools {
		names[i] = p.Name
	}
	return strings.Join(names, ",")
}

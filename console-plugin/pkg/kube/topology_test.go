package kube

import (
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

func mustUnmarshalPool(t *testing.T, doc string, pool string) map[string]interface{} {
	t.Helper()
	var m map[string]interface{}
	if err := yaml.Unmarshal([]byte(doc), &m); err != nil {
		t.Fatalf("parsing merged topology: %v", err)
	}
	pools, ok := m["nodePools"].(map[string]interface{})
	if !ok {
		t.Fatalf("no nodePools in merged topology")
	}
	p, ok := pools[pool].(map[string]interface{})
	if !ok {
		t.Fatalf("pool %q missing from merged topology:\n%s", pool, doc)
	}
	return p
}

func TestMergeTopology_UpsertWithMarker(t *testing.T) {
	merged, _, err := MergeTopology(nil, []PoolSpec{
		{Name: "dra-share", Backend: BackendMock, Profile: "h200"},
	}, nil)
	if err != nil {
		t.Fatalf("merge: %v", err)
	}
	pool := mustUnmarshalPool(t, merged, "dra-share")

	// Ownership marker: the plugin only ever mutates marked pools.
	if pool["managedBy"] != poolManagerValue {
		t.Fatalf("pool must carry the managedBy marker, got %v", pool["managedBy"])
	}
	gpu := pool["gpu"].(map[string]interface{})
	if gpu["backend"] != BackendMock || gpu["profile"] != "h200" {
		t.Fatalf("gpu block wrong: %v", gpu)
	}
	if _, hasOverrides := gpu["overrides"]; hasOverrides {
		t.Fatalf("MIG-off pool must not write overrides, got %v", gpu["overrides"])
	}
}

func TestMergeTopology_MigCapabilityOverrides(t *testing.T) {
	merged, _, err := MergeTopology(nil, []PoolSpec{
		{
			Name: "dra-mig", Backend: BackendMock, Profile: "h200",
			MigEnabled:        true,
			MigDeviceDisabled: []int{2, 0}, // unsorted input must come out sorted
		},
	}, nil)
	if err != nil {
		t.Fatalf("merge: %v", err)
	}
	gpu := mustUnmarshalPool(t, merged, "dra-mig")["gpu"].(map[string]interface{})
	overrides := gpu["overrides"].(map[string]interface{})

	dd := overrides["device_defaults"].(map[string]interface{})
	mig := dd["mig"].(map[string]interface{})
	if mig["mode_current"] != "enabled" || mig["mode_pending"] != "enabled" {
		t.Fatalf("pool default mode must be enabled, got %v", mig)
	}

	// Per-device overrides are a LIST of maps keyed by `index` — the shape
	// profile.mergeDevicesByIndex deep-merges by board coordinate.
	devices := overrides["devices"].([]interface{})
	if len(devices) != 2 {
		t.Fatalf("expected 2 device overrides, got %d", len(devices))
	}
	first := devices[0].(map[string]interface{})
	if first["index"] != 0 {
		t.Fatalf("device overrides must be sorted by index, got %v", devices)
	}
	fm := first["mig"].(map[string]interface{})
	if fm["mode_current"] != "disabled" {
		t.Fatalf("overridden board must be MIG-off, got %v", fm)
	}
}

func TestMergeTopology_PreservesUnmanagedPools(t *testing.T) {
	live := `
nodePoolLabelKey: run.ai/simulated-gpu-node-pool
migStrategy: none
nodePools:
  gitops-owned:
    gpu:
      backend: mock
      profile: h200
  plugin-owned:
    managedBy: gpu-config-plugin
    gpu:
      backend: mock
      profile: h200
      overrides:
        device_defaults:
          mig:
            mode_current: enabled
            mode_pending: enabled
`
	// A deploy that merely omits pools must NEVER delete them (the
	// anti-clobber rule: no implicit deletes, deletion is explicit) —
	// this is what lets the UI deploy one pool at a time.
	merged, deleted, err := MergeTopology([]byte(live), []PoolSpec{
		{Name: "fresh", Backend: BackendMock, Profile: "a100"},
	}, nil)
	if err != nil {
		t.Fatalf("merge: %v", err)
	}
	if deleted != 0 {
		t.Fatalf("omitting a pool must not delete it, got %d deletions", deleted)
	}

	var doc struct {
		NodePools map[string]map[string]interface{} `yaml:"nodePools"`
	}
	if err := yaml.Unmarshal([]byte(merged), &doc); err != nil {
		t.Fatalf("parse: %v", err)
	}
	if _, ok := doc.NodePools["gitops-owned"]; !ok {
		t.Fatalf("unmanaged (chart/GitOps-owned) pool must be passed through untouched")
	}
	if _, ok := doc.NodePools["plugin-owned"]; !ok {
		t.Fatalf("managed pool omitted from the request must be preserved")
	}
	if _, ok := doc.NodePools["fresh"]; !ok {
		t.Fatalf("requested pool missing")
	}
}

func TestMergeTopology_ExplicitDeleteOnly(t *testing.T) {
	live := `
nodePools:
  plugin-owned:
    managedBy: gpu-config-plugin
    gpu:
      backend: mock
      profile: h200
  gitops-owned:
    gpu:
      backend: mock
      profile: h200
`
	// deletePools removes MANAGED pools only; an unmanaged pool named for
	// deletion is left alone (not ours to delete).
	merged, deleted, err := MergeTopology([]byte(live), nil, []string{"plugin-owned", "gitops-owned"})
	if err != nil {
		t.Fatalf("merge: %v", err)
	}
	if deleted != 1 {
		t.Fatalf("only the managed pool may be deleted, got %d deletions", deleted)
	}

	var doc struct {
		NodePools map[string]map[string]interface{} `yaml:"nodePools"`
	}
	if err := yaml.Unmarshal([]byte(merged), &doc); err != nil {
		t.Fatalf("parse: %v", err)
	}
	if _, ok := doc.NodePools["plugin-owned"]; ok {
		t.Fatalf("explicitly deleted managed pool must be gone")
	}
	if _, ok := doc.NodePools["gitops-owned"]; !ok {
		t.Fatalf("unmanaged pool must survive a delete attempt")
	}
}

func TestMergeTopology_UpdatesExistingManagedPool(t *testing.T) {
	live := `
nodePools:
  dra-mig:
    managedBy: gpu-config-plugin
    gpu:
      backend: mock
      profile: h200
      overrides:
        device_defaults:
          mig:
            mode_current: enabled
            mode_pending: enabled
`
	// Same pool, MIG capability now off: the upsert replaces the managed
	// entry wholesale (mode flips off, overrides gone).
	merged, _, err := MergeTopology([]byte(live), []PoolSpec{
		{Name: "dra-mig", Backend: BackendMock, Profile: "h200"},
	}, nil)
	if err != nil {
		t.Fatalf("merge: %v", err)
	}
	gpu := mustUnmarshalPool(t, merged, "dra-mig")["gpu"].(map[string]interface{})
	if _, has := gpu["overrides"]; has {
		t.Fatalf("re-deployed pool must reflect the new capability (no overrides), got %v", gpu["overrides"])
	}
}

func TestMergeTopology_ConvertsLegacyPools(t *testing.T) {
	// A legacy-format live CM (flat fields, no gpu: block): v2 deploy must
	// convert it — the operator treats ANY gpu: block as the new-format
	// marker, so a mixed document would drop legacy fields on parse.
	live := `
nodePoolLabelKey: run.ai/simulated-gpu-node-pool
nodePools:
  default:
    gpuProduct: NVIDIA-L40S
    gpuCount: 8
    gpuMemory: 49152
`
	merged, _, err := MergeTopology([]byte(live), []PoolSpec{
		{Name: "dra-share", Backend: BackendMock, Profile: "h200"},
	}, nil)
	if err != nil {
		t.Fatalf("merge: %v", err)
	}
	pool := mustUnmarshalPool(t, merged, "default")
	gpu, ok := pool["gpu"].(map[string]interface{})
	if !ok {
		t.Fatalf("legacy pool must be converted to the gpu-block shape, got %v", pool)
	}
	if gpu["backend"] != BackendFake {
		t.Fatalf("legacy pool converts to the fake backend, got %v", gpu["backend"])
	}
	overrides := gpu["overrides"].(map[string]interface{})
	dd := overrides["device_defaults"].(map[string]interface{})
	if dd["name"] != "NVIDIA-L40S" {
		t.Fatalf("legacy product must carry into device_defaults.name, got %v", dd["name"])
	}
	if len(overrides["devices"].([]interface{})) != 8 {
		t.Fatalf("legacy gpuCount must become 8 device entries")
	}
}

func TestMergeTopology_Validation(t *testing.T) {
	cases := []struct {
		name   string
		pools  []PoolSpec
		errSub string
	}{
		{"missing name", []PoolSpec{{Backend: BackendMock, Profile: "h200"}}, "name is required"},
		{"bad backend", []PoolSpec{{Name: "x", Backend: "wat", Profile: "h200"}}, "backend must be"},
		{"missing profile", []PoolSpec{{Name: "x", Backend: BackendMock}}, "profile is required"},
	}
	for _, tc := range cases {
		_, _, err := MergeTopology(nil, tc.pools, nil)
		if err == nil || !strings.Contains(err.Error(), tc.errSub) {
			t.Fatalf("%s: expected error containing %q, got %v", tc.name, tc.errSub, err)
		}
	}
}

func TestConvertLegacyPool_OtherDevicesToResources(t *testing.T) {
	pool := convertLegacyPool(map[string]interface{}{
		"gpuProduct": "NVIDIA-A100",
		"gpuCount":   8,
		"gpuMemory":  40960,
		"otherDevices": []interface{}{
			map[string]interface{}{"name": "nvidia.com/mig-1g.5gb", "count": 56},
		},
	})
	resources, ok := pool["resources"].([]interface{})
	if !ok || len(resources) != 1 {
		t.Fatalf("otherDevices must map to resources, got %v", pool["resources"])
	}
	r := resources[0].(map[string]int)
	if r["nvidia.com/mig-1g.5gb"] != 56 {
		t.Fatalf("resource count wrong: %v", r)
	}
}

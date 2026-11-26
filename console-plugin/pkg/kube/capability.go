package kube

import (
	"context"
	"fmt"

	"k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"gopkg.in/yaml.v3"
)

// MIG capability (Phase C): the plugin declares capability, not geometry.
// The carve surface itself ships as the chart-managed mig-profiles-<id>
// ConfigMap (key config.mig.yaml, label fake-gpu-operator/mig-profiles) —
// the nvml-mock engine attaches it to device_defaults.mig.supported_profiles
// at load. Table presence is therefore the capability signal, and the table
// is displayed read-only: letting admins edit partition geometry from the
// admin UI would allow declaring physically impossible boards.

const migTableCMPrefix = "mig-profiles-"
const migTableCMKey = "config.mig.yaml"

// MigCapableProfiles reports which profile ids ship a MIG partition table.
func (c *Client) MigCapableProfiles(ctx context.Context, profileIDs []string) map[string]bool {
	out := make(map[string]bool, len(profileIDs))
	for _, id := range profileIDs {
		_, err := c.clientset.CoreV1().ConfigMaps(c.namespace).Get(ctx, migTableCMPrefix+id, metav1.GetOptions{})
		out[id] = err == nil
	}
	return out
}

// MigProfileInfo is one row of a profile's partition table, for display.
type MigProfileInfo struct {
	Name      string `json:"name"`
	MemoryMB  int    `json:"memoryMB"`
	Instances int    `json:"instances"`
	Slices    int    `json:"slices"`
}

// MigProfileTable returns the partition table rows for a profile, or nil
// when the profile has no table (non-MIG product).
func (c *Client) MigProfileTable(ctx context.Context, profileID string) ([]MigProfileInfo, error) {
	cm, err := c.clientset.CoreV1().ConfigMaps(c.namespace).Get(ctx, migTableCMPrefix+profileID, metav1.GetOptions{})
	if err != nil {
		if errors.IsNotFound(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("loading MIG table %s%s: %w", migTableCMPrefix, profileID, err)
	}
	raw, ok := cm.Data[migTableCMKey]
	if !ok {
		return nil, fmt.Errorf("MIG table %s%s missing key %q", migTableCMPrefix, profileID, migTableCMKey)
	}

	var table struct {
		SupportedProfiles []struct {
			Name      string                 `yaml:"name"`
			MemoryMB  int                    `yaml:"memory_mb"`
			Instances int                    `yaml:"instances"`
			Slices    int                    `yaml:"slices"`
			Placements []map[string]interface{} `yaml:"placements"`
		} `yaml:"supported_profiles"`
	}
	if err := yaml.Unmarshal([]byte(raw), &table); err != nil {
		return nil, fmt.Errorf("parsing MIG table %s%s: %w", migTableCMPrefix, profileID, err)
	}

	rows := make([]MigProfileInfo, 0, len(table.SupportedProfiles))
	for _, p := range table.SupportedProfiles {
		if p.Name == "" {
			continue
		}
		rows = append(rows, MigProfileInfo{
			Name:      p.Name,
			MemoryMB:  p.MemoryMB,
			Instances: p.Instances,
			Slices:    p.Slices,
		})
	}
	return rows, nil
}

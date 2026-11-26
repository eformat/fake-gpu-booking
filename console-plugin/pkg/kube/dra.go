package kube

import (
	"context"
	"fmt"
	"sort"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// DRA status (Phase C): read-only health view of the DRA surface —
// ResourceSlices per pool/node, DeviceClasses, and claim counts. The
// booking plugin owns enforcement; this panel makes the driver's view
// visible next to the topology the admin declares.

// DRAStatus aggregates the cluster's DRA state. Enabled is false (with an
// Error note) on clusters where resource.k8s.io/v1 is not served or the
// plugin lacks RBAC — the UI renders the section as absent, not broken.
type DRAStatus struct {
	Enabled         bool          `json:"enabled"`
	Error           string        `json:"error,omitempty"`
	Slices          []SliceStatus `json:"slices,omitempty"`
	DeviceClasses   []string      `json:"deviceClasses,omitempty"`
	ClaimsPending   int           `json:"claimsPending"`
	ClaimsAllocated int           `json:"claimsAllocated"`
}

// SliceStatus is one ResourceSlice: the driver's published device pool on
// one node. Pool comes from the nodeSelector's pool label; Node from the
// hostname selector.
type SliceStatus struct {
	Pool    string `json:"pool"`
	Node    string `json:"node"`
	Driver  string `json:"driver"`
	Devices int    `json:"devices"`
}

var draGVR = schema.GroupVersionResource{Group: "resource.k8s.io", Version: "v1"}

func draResource(resource string) schema.GroupVersionResource {
	return schema.GroupVersionResource{Group: "resource.k8s.io", Version: "v1", Resource: resource}
}

func (c *Client) GetDRAStatus(ctx context.Context) *DRAStatus {
	status := &DRAStatus{}
	if c.dynamicClient == nil {
		status.Error = "k8s client not available"
		return status
	}

	slices, err := c.dynamicClient.Resource(draResource("resourceslices")).List(ctx, metav1.ListOptions{})
	if err != nil {
		status.Error = fmt.Sprintf("resourceslices: %v", err)
		return status
	}
	status.Enabled = true

	for _, item := range slices.Items {
		spec, _ := item.Object["spec"].(map[string]interface{})
		if spec == nil {
			continue
		}
		// DRA v1 GA shape: nodeName directly on the slice; the driver
		// publishes one pool per node (pool.name, nodeName fallback —
		// same convention as the booking plugin's discovery).
		node := mapString(spec["nodeName"])
		pool := node
		if p, ok := spec["pool"].(map[string]interface{}); ok {
			if name := mapString(p["name"]); name != "" {
				pool = name
			}
		}
		s := SliceStatus{
			Driver: mapString(spec["driver"]),
			Node:   node,
			Pool:   pool,
		}
		if devices, ok := spec["devices"].([]interface{}); ok {
			s.Devices = len(devices)
		}
		status.Slices = append(status.Slices, s)
	}
	sort.Slice(status.Slices, func(i, j int) bool {
		if status.Slices[i].Pool != status.Slices[j].Pool {
			return status.Slices[i].Pool < status.Slices[j].Pool
		}
		return status.Slices[i].Node < status.Slices[j].Node
	})

	if classes, err := c.dynamicClient.Resource(draResource("deviceclasses")).List(ctx, metav1.ListOptions{}); err == nil {
		for _, item := range classes.Items {
			status.DeviceClasses = append(status.DeviceClasses, item.GetName())
		}
		sort.Strings(status.DeviceClasses)
	}

	if claims, err := c.dynamicClient.Resource(draResource("resourceclaims")).Namespace("").List(ctx, metav1.ListOptions{}); err == nil {
		for _, item := range claims.Items {
			if st, ok := item.Object["status"].(map[string]interface{}); ok && st["allocation"] != nil {
				status.ClaimsAllocated++
			} else {
				status.ClaimsPending++
			}
		}
	}

	return status
}

func mapString(v interface{}) string {
	s, _ := v.(string)
	return s
}

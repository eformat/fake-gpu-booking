export interface MIGSlice {
  name: string;
  count: number;
}

export interface GPUProfile {
  id: string;
  name: string;
  product: string;
  architecture: string;
  memory: string;
  gpuCount: number;
  gpuMemoryMB: number;
  migSupport: boolean;
  migFamily: string;
  migSlices: MIGSlice[] | null;
  /** cluster truth: a MIG partition table (mig-profiles-<id> CM) exists */
  migCapable?: boolean;
}

export interface MIGFamily {
  id: string;
  match: string;
  slices: string[];
}

export interface DeployRequest {
  version?: number;
  // v2 multi-pool (DRA world)
  pools?: PoolSpec[];
  deletePools?: string[];
  // legacy single-pool (device-plugin world, other environments)
  profile?: string;
  gpuProduct?: string;
  gpuCount?: number;
  gpuMemory?: number;
  migStrategy?: string;
  migSlices?: MIGSlice[];
  targetNodes?: string[];
}

export type PoolBackend = 'mock' | 'fake';

export interface PoolSpec {
  name: string;
  backend: PoolBackend;
  profile: string;
  migEnabled: boolean;
  migDeviceDisabled?: number[];
  nodes: string[];
  unassign?: string[];
}

export interface MigProfileInfo {
  name: string;
  memoryMB: number;
  instances: number;
  slices: number;
}

export interface StepResult {
  step: string;
  status: string;
  message?: string;
}

export interface DeployResult {
  steps: StepResult[];
}

export interface NodeStatus {
  name: string;
  ready: boolean;
  gpuPool: string;
  migEnabled: boolean;
}

export interface WorkloadStatus {
  name: string;
  ready: number;
  desired: number;
}

export interface DRAStatus {
  enabled: boolean;
  error?: string;
  slices?: DRASliceStatus[];
  deviceClasses?: string[];
  claimsPending: number;
  claimsAllocated: number;
}

export interface DRASliceStatus {
  pool: string;
  node: string;
  driver: string;
  devices: number;
}

export interface LivePool {
  name: string;
  backend: string;
  profile: string;
  migEnabled: boolean;
  managed: boolean;
}

export interface ClusterStatus {
  nodes: NodeStatus[];
  deployments: WorkloadStatus[];
  daemonSets: WorkloadStatus[];
  dra?: DRAStatus;
  pools?: LivePool[];
}

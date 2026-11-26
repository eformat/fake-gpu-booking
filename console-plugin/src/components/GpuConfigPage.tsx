import * as React from 'react';
import { Helmet } from 'react-helmet';
import {
  PageSection,
  Title, Button,
  Tabs, Tab, TabTitleText,
  Gallery,
  Toolbar, ToolbarContent, ToolbarItem,
  FormGroup, TextInput, FormSelect, FormSelectOption,
  Card, CardTitle, CardBody,
  Alert,
} from '@patternfly/react-core';
import { SyncIcon, TrashIcon } from '@patternfly/react-icons';
import { useAuth } from '../utils/AuthContext';
import { useProfiles, useCurrentConfig, useClusterStatus } from '../utils/hooks';
import { DeployRequest, PoolBackend, MIGSlice } from '../utils/constants';
import ProfileCard from './ProfileCard';
import MigConfigPanel from './MigConfigPanel';
import MigSlicePanel from './MigSlicePanel';
import CustomProfileForm, { CustomConfig } from './CustomProfileForm';
import NodePicker from './NodePicker';
import StatusPanel from './StatusPanel';
import DeployModal from './DeployModal';
import './styles.css';

const GpuConfigPage: React.FC = () => {
  const { isAdmin } = useAuth();
  const { profiles, migFamilies } = useProfiles();
  const { config: currentConfig, fetchConfig } = useCurrentConfig();
  const { status, fetchStatus } = useClusterStatus();

  const [activeTab, setActiveTab] = React.useState<string | number>('builtin');
  const [selectedProfileId, setSelectedProfileId] = React.useState<string | null>(null);
  const [migSlices, setMigSlices] = React.useState<MIGSlice[]>([]);
  const [customConfig, setCustomConfig] = React.useState<CustomConfig>({
    gpuProduct: '', gpuCount: 8, gpuMemory: 49152, migEnabled: false,
  });

  // v2 pool draft (builtin profiles → DRA-aware multi-pool flow)
  const [poolName, setPoolName] = React.useState('');
  const [backend, setBackend] = React.useState<PoolBackend>('mock');
  const [migEnabled, setMigEnabled] = React.useState(false);
  const [migDeviceDisabled, setMigDeviceDisabled] = React.useState<number[]>([]);
  const [selectedNodes, setSelectedNodes] = React.useState<string[]>([]);

  // explicit removal of a live plugin-managed pool
  const [removePool, setRemovePool] = React.useState<string | null>(null);

  const [deployRequest, setDeployRequest] = React.useState<DeployRequest | null>(null);
  const [modalOpen, setModalOpen] = React.useState(false);

  const selectedProfile = profiles.find((p) => p.id === selectedProfileId) || null;

  // cluster truth: which profiles ship a MIG partition table here
  const migCapable = selectedProfile ? selectedProfile.migCapable !== false && selectedProfile.migSupport : false;

  const livePools = status?.pools || [];

  const customMigFamily = React.useMemo(() => {
    const product = customConfig.gpuProduct.toUpperCase();
    if (product.includes('VERA RUBIN') || product.includes('VR200')) return migFamilies.find((f) => f.id === 'vera-rubin') || null;
    if (product.includes('GB300')) return migFamilies.find((f) => f.id === 'gb300') || null;
    if (product.includes('GB200')) return migFamilies.find((f) => f.id === 'gb200') || null;
    if (product.includes('H200')) return migFamilies.find((f) => f.id === 'h200') || null;
    if (product.includes('80GB') || product.includes('H100') || product.includes('B200')) return migFamilies.find((f) => f.id === '80gb') || null;
    if (product.includes('40GB') || product.includes('A100')) return migFamilies.find((f) => f.id === '40gb') || null;
    return null;
  }, [customConfig.gpuProduct, migFamilies]);

  const customMigAvailable = customMigFamily !== null;

  React.useEffect(() => {
    if (!customMigAvailable && customConfig.migEnabled) {
      setCustomConfig((prev) => ({ ...prev, migEnabled: false }));
    }
  }, [customMigAvailable]);

  // Selecting a profile seeds the pool draft; existing pools with the same
  // name get edited (their live capability + nodes prefill the draft).
  React.useEffect(() => {
    if (!selectedProfileId) return;
    setPoolName((prev) => (prev && prev !== selectedProfileId ? prev : selectedProfileId));
    const live = livePools.find((p) => p.profile === selectedProfileId);
    if (live) {
      setPoolName(live.name);
      setBackend((live.backend as PoolBackend) || 'mock');
      setMigEnabled(live.migEnabled);
      setMigDeviceDisabled([]);
    } else {
      setMigEnabled(false);
      setMigDeviceDisabled([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedProfileId]);

  React.useEffect(() => {
    if (selectedProfile?.migSlices) {
      setMigSlices([...selectedProfile.migSlices]);
    } else {
      setMigSlices([]);
    }
  }, [selectedProfileId]);

  React.useEffect(() => {
    if (status?.nodes && selectedNodes.length === 0) {
      const inScope = status.nodes.filter((n) => n.gpuPool === poolName).map((n) => n.name);
      if (inScope.length > 0) {
        setSelectedNodes(inScope);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, poolName]);

  const buildV2Request = (): DeployRequest => {
    const assigned = selectedNodes;
    const liveInPool = (status?.nodes || []).filter((n) => n.gpuPool === poolName).map((n) => n.name);
    const unassign = liveInPool.filter((n) => !assigned.includes(n));
    const pools = [{
      name: poolName,
      backend,
      profile: selectedProfile!.id,
      migEnabled,
      migDeviceDisabled: migDeviceDisabled.length > 0 ? migDeviceDisabled : undefined,
      nodes: assigned,
      unassign: unassign.length > 0 ? unassign : undefined,
    }];
    const req: DeployRequest = { version: 2, pools };
    if (removePool) {
      req.deletePools = [removePool];
    }
    return req;
  };

  // Nodes checked into the draft that currently serve another pool — the
  // deploy moves them (surfaced as a warning in the confirm modal).
  const movedNodes = (status?.nodes || [])
    .filter((n) => selectedNodes.includes(n.name) && n.gpuPool && n.gpuPool !== poolName)
    .map((n) => ({ node: n.name, from: n.gpuPool!, to: poolName }));

  const handleDeploy = () => {
    if (activeTab === 'builtin' && selectedProfile) {
      setDeployRequest(buildV2Request());
    } else {
      // Custom products run the legacy single-pool (device-plugin) flow.
      setDeployRequest({
        profile: 'custom',
        gpuProduct: customConfig.gpuProduct,
        gpuCount: customConfig.gpuCount,
        gpuMemory: customConfig.gpuMemory,
        migStrategy: customConfig.migEnabled ? 'mixed' : 'none',
        migSlices: customConfig.migEnabled ? migSlices.filter((s) => s.count > 0) : [],
        targetNodes: selectedNodes,
      });
    }
    setModalOpen(true);
  };

  const handleRemovePool = (name: string) => {
    setRemovePool(name);
    setDeployRequest({ version: 2, pools: [], deletePools: [name] });
    setModalOpen(true);
  };

  const handleModalComplete = () => {
    setRemovePool(null);
    fetchConfig();
    fetchStatus();
  };

  const handleRefresh = () => {
    fetchConfig();
    fetchStatus();
  };

  const canDeploy = isAdmin && (
    (activeTab === 'builtin' && selectedProfileId && poolName) ||
    (activeTab === 'custom' && customConfig.gpuProduct && selectedNodes.length > 0)
  );

  return (
    <>
      <Helmet><title>GPU Configuration</title></Helmet>
        <PageSection variant="default">
          <Toolbar>
            <ToolbarContent>
              <ToolbarItem>
                <Title headingLevel="h1">GPU Profile Configuration</Title>
              </ToolbarItem>
              <ToolbarItem align={{ default: 'alignEnd' }}>
                <Button variant="plain" onClick={handleRefresh} aria-label="Refresh">
                  <SyncIcon />
                </Button>
                <Button
                  variant="primary"
                  onClick={handleDeploy}
                  isDisabled={!canDeploy}
                  style={{ marginLeft: '0.5rem' }}
                >
                  Deploy
                </Button>
              </ToolbarItem>
            </ToolbarContent>
          </Toolbar>
        </PageSection>

        <PageSection>
          <Tabs activeKey={activeTab} onSelect={(_e, key) => setActiveTab(key)}>
            <Tab eventKey="builtin" title={<TabTitleText>Builtin Profiles</TabTitleText>}>
              <Gallery hasGutter style={{ marginTop: '1rem' }} className="gpu-profile-gallery">
                {profiles.map((p) => (
                  <ProfileCard
                    key={p.id}
                    profile={p}
                    isActive={
                      // Active = a pool of this profile is SERVING NODES (the
                      // live truth) — not merely present in the topology
                      // (empty husks from retired pools would otherwise show
                      // as Active). Legacy fallback for non-pool environments.
                      livePools.some(
                        (pool) => pool.profile === p.id &&
                          (status?.nodes || []).some((n) => n.gpuPool === pool.name)
                      ) || (livePools.length === 0 && currentConfig?.profile === p.id)
                    }
                    isSelected={selectedProfileId === p.id}
                    isAdmin={isAdmin}
                    onSelect={() => setSelectedProfileId(p.id)}
                  />
                ))}
              </Gallery>
            </Tab>
            <Tab eventKey="custom" title={<TabTitleText>Custom</TabTitleText>}>
              <div style={{ marginTop: '1rem', maxWidth: '600px' }}>
                <Alert variant="info" isInline title="Custom products use the legacy device-plugin (single-pool) deploy path." style={{ marginBottom: '1rem' }} />
                <CustomProfileForm config={customConfig} migAvailable={customMigAvailable} onChange={setCustomConfig} />
              </div>
            </Tab>
          </Tabs>
        </PageSection>

        {activeTab === 'builtin' && selectedProfile && (
          <PageSection>
            <Card>
              <CardTitle>Pool: {poolName || '(name it)'}</CardTitle>
              <CardBody>
                <div style={{ display: 'flex', gap: '1rem', maxWidth: '600px' }}>
                  <FormGroup label="Pool name" fieldId="pool-name" isRequired>
                    <TextInput
                      id="pool-name"
                      value={poolName}
                      onChange={(_e, v) => setPoolName(v)}
                      placeholder="e.g. dra-share"
                      isRequired
                    />
                  </FormGroup>
                  <FormGroup label="Backend" fieldId="pool-backend">
                    <FormSelect
                      id="pool-backend"
                      value={backend}
                      onChange={(_e, v) => setBackend(v as PoolBackend)}
                    >
                      <FormSelectOption value="mock" label="Mock (DRA driver)" />
                      <FormSelectOption value="fake" label="Fake (device-plugin)" />
                    </FormSelect>
                  </FormGroup>
                </div>
                {!migCapable && (
                  <Alert
                    variant="info"
                    isInline
                    title="This profile has no MIG partition table on this cluster — boards serve whole-GPU claims only."
                    style={{ marginTop: '1rem' }}
                  />
                )}
              </CardBody>
            </Card>
          </PageSection>
        )}

        {activeTab === 'builtin' && selectedProfile && migCapable && (
          <PageSection>
            <MigConfigPanel
              profileId={selectedProfile.id}
              boardCount={selectedProfile.gpuCount}
              migEnabled={migEnabled}
              migDeviceDisabled={migDeviceDisabled}
              onChange={(enabled, disabled) => {
                setMigEnabled(enabled);
                setMigDeviceDisabled(disabled);
              }}
            />
          </PageSection>
        )}

        {(activeTab === 'custom' && customConfig.migEnabled && customMigFamily) && (
          <PageSection>
            <MigSlicePanel
              migFamily={customMigFamily}
              slices={migSlices}
              onChange={setMigSlices}
            />
          </PageSection>
        )}

        {status?.nodes && activeTab === 'builtin' && selectedProfile && (
          <PageSection>
            <NodePicker
              nodes={status.nodes}
              poolName={poolName || selectedProfile.id}
              selectedNodes={selectedNodes}
              onChange={setSelectedNodes}
            />
          </PageSection>
        )}

        {status?.nodes && activeTab === 'custom' && (
          <PageSection>
            <NodePicker
              nodes={status.nodes}
              poolName="default"
              selectedNodes={selectedNodes}
              onChange={setSelectedNodes}
            />
          </PageSection>
        )}

        {livePools.length > 0 && (
          <PageSection>
            <Card>
              <CardTitle>Deployed Node Pools</CardTitle>
              <CardBody>
                {livePools.map((pool) => (
                  <div key={pool.name} style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.5rem' }}>
                    <strong style={{ minWidth: '8rem' }}>{pool.name}</strong>
                    <span>{pool.backend}</span>
                    <span>· {pool.profile || 'flat'}</span>
                    <span>{pool.migEnabled ? '· MIG capable' : '· MIG off'}</span>
                    {!pool.managed && <em style={{ color: 'var(--pf-v6-global--Color--200)' }}>(chart-managed)</em>}
                    {pool.managed && isAdmin && (
                      <Button
                        variant="link"
                        isDanger
                        icon={<TrashIcon />}
                        onClick={() => handleRemovePool(pool.name)}
                      >
                        Remove
                      </Button>
                    )}
                  </div>
                ))}
              </CardBody>
            </Card>
          </PageSection>
        )}

        <PageSection>
          <StatusPanel status={status} currentConfig={currentConfig} />
        </PageSection>
      <DeployModal
        isOpen={modalOpen}
        request={deployRequest}
        movedNodes={activeTab === 'builtin' ? movedNodes : []}
        onClose={() => {
          setModalOpen(false);
          setRemovePool(null);
        }}
        onComplete={handleModalComplete}
      />
    </>
  );
};

export default GpuConfigPage;

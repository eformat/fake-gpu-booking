import * as React from 'react';
import {
  Modal, ModalVariant, ModalBody, ModalFooter, ModalHeader,
  Button, Alert, ActionGroup,
  DescriptionList, DescriptionListGroup, DescriptionListTerm, DescriptionListDescription,
  Label,
} from '@patternfly/react-core';
import { CheckCircleIcon, ExclamationCircleIcon } from '@patternfly/react-icons';
import { DeployRequest, DeployResult } from '../utils/constants';
import { deployProfile } from '../utils/api';

interface Props {
  isOpen: boolean;
  request: DeployRequest | null;
  /** nodes checked into a pool that currently serve another pool (explicit moves) */
  movedNodes?: { node: string; from: string; to: string }[];
  onClose: () => void;
  onComplete: () => void;
}

const DeployModal: React.FC<Props> = ({ isOpen, request, movedNodes, onClose, onComplete }) => {
  const [deploying, setDeploying] = React.useState(false);
  const [result, setResult] = React.useState<DeployResult | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const handleDeploy = async () => {
    if (!request) return;
    setDeploying(true);
    setError(null);
    setResult(null);
    try {
      const res = await deployProfile(request);
      setResult(res);
      onComplete();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Deploy failed');
    } finally {
      setDeploying(false);
    }
  };

  const handleClose = () => {
    setResult(null);
    setError(null);
    setDeploying(false);
    onClose();
  };

  if (!request) return null;

  const isV2 = Boolean(request.version && request.version >= 2);
  const migSliceStr = request.migSlices?.filter((s) => s.count > 0)
    .map((s) => `${s.name.replace('nvidia.com/mig-', '')}: ${s.count}`)
    .join(', ');

  return (
    <Modal
      variant={ModalVariant.medium}
      isOpen={isOpen}
      onClose={handleClose}
    >
      <ModalHeader title={result ? 'Deploy Result' : 'Deploy GPU Configuration'} />
      <ModalBody>
        {!result && !error && (
          <>
            {isV2 ? (
              <>
                <p style={{ marginBottom: '1rem' }}>
                  Merge the following node pool(s) into the topology (managed pools only —
                  other pools are never touched)?
                </p>
                {(request.pools || []).map((pool) => (
                  <DescriptionList key={pool.name} isHorizontal isCompact style={{ marginBottom: '1rem' }}>
                    <DescriptionListGroup>
                      <DescriptionListTerm>Pool</DescriptionListTerm>
                      <DescriptionListDescription><Label color="blue" isCompact>{pool.name}</Label></DescriptionListDescription>
                    </DescriptionListGroup>
                    <DescriptionListGroup>
                      <DescriptionListTerm>Profile / Backend</DescriptionListTerm>
                      <DescriptionListDescription>{pool.profile} · {pool.backend === 'mock' ? 'mock (DRA)' : 'fake (device-plugin)'}</DescriptionListDescription>
                    </DescriptionListGroup>
                    <DescriptionListGroup>
                      <DescriptionListTerm>MIG Capability</DescriptionListTerm>
                      <DescriptionListDescription>
                        {pool.migEnabled
                          ? `enabled${pool.migDeviceDisabled?.length ? ` (${pool.migDeviceDisabled.length} board(s) forced off)` : ''}`
                          : 'off (whole boards)'}
                      </DescriptionListDescription>
                    </DescriptionListGroup>
                    <DescriptionListGroup>
                      <DescriptionListTerm>Nodes</DescriptionListTerm>
                      <DescriptionListDescription>
                        {pool.nodes?.length
                          ? pool.nodes.map((n) => <Label key={n} isCompact style={{ marginRight: '0.25rem' }}>{n}</Label>)
                          : 'none'}
                        {pool.unassign?.length ? <span style={{ display: 'block' }}>dropping: {pool.unassign.join(', ')}</span> : null}
                      </DescriptionListDescription>
                    </DescriptionListGroup>
                  </DescriptionList>
                ))}
                {request.deletePools?.length ? (
                  <Alert variant="warning" isInline title={`Removing pool(s): ${request.deletePools.join(', ')} — their nodes will be unlabeled.`} style={{ marginBottom: '1rem' }} />
                ) : null}
                {movedNodes && movedNodes.length > 0 ? (
                  <Alert
                    variant="warning"
                    isInline
                    title={`Node(s) move between pools: ${movedNodes.map((m) => `${m.node} (${m.from} → ${m.to})`).join(', ')}. Their previous pools keep existing but lose these nodes.`}
                    style={{ marginBottom: '1rem' }}
                  />
                ) : null}
                <Alert variant="warning" isInline title="This updates the topology ConfigMap (merge — plugin-managed pools only), relabels assigned nodes, and restarts GPU operator workloads." />
              </>
            ) : (
              <>
                <p style={{ marginBottom: '1rem' }}>
                  Deploy the following configuration to {request.targetNodes?.length || 0} selected node(s)?
                </p>
                <DescriptionList isHorizontal isCompact>
                  <DescriptionListGroup>
                    <DescriptionListTerm>Profile</DescriptionListTerm>
                    <DescriptionListDescription>{request.profile}</DescriptionListDescription>
                  </DescriptionListGroup>
                  <DescriptionListGroup>
                    <DescriptionListTerm>GPU Product</DescriptionListTerm>
                    <DescriptionListDescription>{request.gpuProduct}</DescriptionListDescription>
                  </DescriptionListGroup>
                  <DescriptionListGroup>
                    <DescriptionListTerm>GPU Count</DescriptionListTerm>
                    <DescriptionListDescription>{request.gpuCount}</DescriptionListDescription>
                  </DescriptionListGroup>
                  <DescriptionListGroup>
                    <DescriptionListTerm>Target Nodes</DescriptionListTerm>
                    <DescriptionListDescription>
                      {request.targetNodes?.map((n) => (
                        <Label key={n} isCompact style={{ marginRight: '0.25rem' }}>{n}</Label>
                      ))}
                    </DescriptionListDescription>
                  </DescriptionListGroup>
                  <DescriptionListGroup>
                    <DescriptionListTerm>MIG Strategy</DescriptionListTerm>
                    <DescriptionListDescription>{request.migStrategy || 'none'}</DescriptionListDescription>
                  </DescriptionListGroup>
                  {migSliceStr && (
                    <DescriptionListGroup>
                      <DescriptionListTerm>MIG Slices</DescriptionListTerm>
                      <DescriptionListDescription>{migSliceStr}</DescriptionListDescription>
                    </DescriptionListGroup>
                  )}
                </DescriptionList>
                <Alert variant="warning" isInline title="This will update the topology ConfigMap, label selected nodes, unlabel deselected nodes, and restart GPU operator workloads." style={{ marginTop: '1rem' }} />
              </>
            )}
          </>
        )}

        {error && <Alert variant="danger" isInline title={error} />}

        {result && (
          <div>
            {result.steps.map((step) => (
              <div key={step.step} style={{ marginBottom: '0.5rem' }}>
                {step.status === 'ok' ? (
                  <Label color="green" icon={<CheckCircleIcon />}>
                    {step.step}{step.message ? `: ${step.message}` : ''}
                  </Label>
                ) : (
                  <Label color="red" icon={<ExclamationCircleIcon />}>
                    {step.step}: {step.message}
                  </Label>
                )}
              </div>
            ))}
          </div>
        )}
      </ModalBody>
      <ModalFooter>
        <ActionGroup>
          {result ? (
            <Button onClick={handleClose}>Close</Button>
          ) : (
            <>
              <Button variant="primary" onClick={handleDeploy} isDisabled={deploying} isLoading={deploying}>
                {deploying ? 'Deploying...' : 'Deploy'}
              </Button>
              <Button variant="link" onClick={handleClose} isDisabled={deploying}>
                Cancel
              </Button>
            </>
          )}
        </ActionGroup>
      </ModalFooter>
    </Modal>
  );
};

export default DeployModal;

import * as React from 'react';
import {
  Card, CardTitle, CardBody,
  DescriptionList, DescriptionListGroup, DescriptionListTerm, DescriptionListDescription,
  Label, Spinner,
} from '@patternfly/react-core';
import { CheckCircleIcon, ExclamationCircleIcon } from '@patternfly/react-icons';
import { ClusterStatus, DeployRequest } from '../utils/constants';

interface Props {
  status: ClusterStatus | null;
  currentConfig: DeployRequest | null;
}

const StatusPanel: React.FC<Props> = ({ status, currentConfig }) => {
  if (!status) {
    return (
      <Card>
        <CardTitle>Cluster Status</CardTitle>
        <CardBody><Spinner size="md" /> Loading...</CardBody>
      </Card>
    );
  }

  const readyNodes = status.nodes?.filter((n) => n.ready).length || 0;
  const totalNodes = status.nodes?.length || 0;

  return (
    <Card>
      <CardTitle>Cluster Status</CardTitle>
      <CardBody>
        <DescriptionList isHorizontal isCompact>
          <DescriptionListGroup>
            <DescriptionListTerm>Active Profile</DescriptionListTerm>
            <DescriptionListDescription>
              {currentConfig ? (
                <Label color="blue">
                  {currentConfig.version && currentConfig.version >= 2
                    ? `${currentConfig.pools?.length || 0} pool(s) (v2)`
                    : `${currentConfig.profile} (${currentConfig.gpuProduct})`}
                </Label>
              ) : (
                <Label color="grey">None configured</Label>
              )}
            </DescriptionListDescription>
          </DescriptionListGroup>
          <DescriptionListGroup>
            <DescriptionListTerm>Worker Nodes</DescriptionListTerm>
            <DescriptionListDescription>{readyNodes} Ready / {totalNodes} Total</DescriptionListDescription>
          </DescriptionListGroup>
          {status.deployments && (
            <DescriptionListGroup>
              <DescriptionListTerm>Deployments</DescriptionListTerm>
              <DescriptionListDescription>
                {status.deployments.filter((d) => d.desired > 0).map((d) => (
                  <div key={d.name}>
                    {d.ready === d.desired ? (
                      <CheckCircleIcon color="green" />
                    ) : (
                      <ExclamationCircleIcon color="orange" />
                    )}{' '}
                    {d.name} ({d.ready}/{d.desired})
                  </div>
                ))}
              </DescriptionListDescription>
            </DescriptionListGroup>
          )}
          {status.daemonSets && (
            <DescriptionListGroup>
              <DescriptionListTerm>DaemonSets</DescriptionListTerm>
              <DescriptionListDescription>
                {status.daemonSets.map((ds) => (
                  <div key={ds.name}>
                    {ds.ready === ds.desired ? (
                      <CheckCircleIcon color="green" />
                    ) : (
                      <ExclamationCircleIcon color="orange" />
                    )}{' '}
                    {ds.name} ({ds.ready}/{ds.desired})
                  </div>
                ))}
              </DescriptionListDescription>
            </DescriptionListGroup>
          )}
          {status.pools && status.pools.length > 0 && (
            <DescriptionListGroup>
              <DescriptionListTerm>Node Pools</DescriptionListTerm>
              <DescriptionListDescription>
                {status.pools.map((p) => (
                  <div key={p.name}>
                    {p.name} — {p.backend}{p.profile ? ` / ${p.profile}` : ''}
                    {p.migEnabled ? ' · MIG capable' : ' · MIG off'}
                    {p.managed ? '' : ' · chart-managed'}
                  </div>
                ))}
              </DescriptionListDescription>
            </DescriptionListGroup>
          )}
          {status.dra && (
            <DescriptionListGroup>
              <DescriptionListTerm>DRA Resources</DescriptionListTerm>
              <DescriptionListDescription>
                {status.dra.enabled ? (
                  <>
                    {status.dra.slices?.map((s) => (
                      <div key={`${s.pool}/${s.node}`}>
                        {s.pool || s.node}: {s.devices} device(s) · {s.driver}
                      </div>
                    ))}
                    <div>
                      {status.dra.deviceClasses?.length || 0} DeviceClass(es) ·{' '}
                      {status.dra.claimsAllocated} claim(s) allocated, {status.dra.claimsPending} pending
                    </div>
                  </>
                ) : (
                  <span style={{ color: 'var(--pf-v6-global--Color--200)' }}>
                    not served on this cluster{status.dra.error ? ` (${status.dra.error})` : ''}
                  </span>
                )}
              </DescriptionListDescription>
            </DescriptionListGroup>
          )}
        </DescriptionList>
      </CardBody>
    </Card>
  );
};

export default StatusPanel;

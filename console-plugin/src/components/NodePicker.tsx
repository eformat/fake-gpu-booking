import * as React from 'react';
import {
  Card, CardTitle, CardBody,
  DataList, DataListItem, DataListItemRow, DataListItemCells, DataListCell, DataListCheck,
  Label,
} from '@patternfly/react-core';
import { CheckCircleIcon, ExclamationCircleIcon } from '@patternfly/react-icons';
import { NodeStatus } from '../utils/constants';

interface Props {
  nodes: NodeStatus[];
  /** the draft pool being deployed */
  poolName: string;
  selectedNodes: string[];
  onChange: (nodes: string[]) => void;
}

/**
 * Node assignment for the pool being deployed (Phase C): checked nodes
 * join the pool — including nodes currently serving another pool, which
 * MOVE to it (explicit, labeled, one deploy). Unchecking a node of THIS
 * pool drops it; unchecking a node of another pool leaves that pool
 * untouched (edit that pool to change its membership).
 */
const NodePicker: React.FC<Props> = ({ nodes, poolName, selectedNodes, onChange }) => {
  const toggle = (name: string) => {
    if (selectedNodes.includes(name)) {
      onChange(selectedNodes.filter((n) => n !== name));
    } else {
      onChange([...selectedNodes, name]);
    }
  };

  return (
    <Card>
      <CardTitle>Pool Nodes</CardTitle>
      <CardBody>
        <p style={{ marginBottom: '0.5rem' }}>
          Checked nodes join pool <strong>{poolName}</strong>; unchecked nodes are dropped from it.
          A node checked into this pool moves here even if it currently serves another pool.
        </p>
        <DataList aria-label="Pool node assignment" isCompact>
          {nodes.map((node) => {
            const inThisPool = node.gpuPool === poolName;
            const inOtherPool = Boolean(node.gpuPool) && !inThisPool;
            const willMove = inOtherPool && selectedNodes.includes(node.name);
            return (
              <DataListItem key={node.name} id={`node-${node.name}`}>
                <DataListItemRow>
                  <DataListCheck
                    id={`node-check-${node.name}`}
                    aria-labelledby={`node-label-${node.name}`}
                    isChecked={selectedNodes.includes(node.name) || (inThisPool && !selectedNodes.includes(node.name))}
                    onChange={(_event, _checked) => toggle(node.name)}
                  />
                  <DataListItemCells
                    dataListCells={[
                      <DataListCell key="name" id={`node-label-${node.name}`}>
                        <strong>{node.name}</strong>
                      </DataListCell>,
                      <DataListCell key="ready" width={2}>
                        {node.ready ? (
                          <Label color="green" icon={<CheckCircleIcon />} isCompact>Ready</Label>
                        ) : (
                          <Label color="red" icon={<ExclamationCircleIcon />} isCompact>Not Ready</Label>
                        )}
                      </DataListCell>,
                      <DataListCell key="gpu" width={5}>
                        {willMove ? (
                          <Label color="orange" isCompact>moves from {node.gpuPool}</Label>
                        ) : inThisPool ? (
                          <Label color="blue" isCompact>serves {node.gpuPool}</Label>
                        ) : node.gpuPool ? (
                          <Label color="grey" isCompact>serves {node.gpuPool} (untouched)</Label>
                        ) : (
                          <Label color="grey" isCompact>no pool</Label>
                        )}
                      </DataListCell>,
                    ]}
                  />
                </DataListItemRow>
              </DataListItem>
            );
          })}
        </DataList>
      </CardBody>
    </Card>
  );
};

export default NodePicker;

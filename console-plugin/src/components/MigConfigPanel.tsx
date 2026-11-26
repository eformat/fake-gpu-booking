import * as React from 'react';
import {
  Card, CardTitle, CardBody,
  FormGroup, Switch, Checkbox,
  HelperText, HelperTextItem,
  Title,
} from '@patternfly/react-core';
import { MigProfileInfo } from '../utils/constants';
import { useMigProfiles } from '../utils/hooks';

interface Props {
  profileId: string;
  /** boards the device-plugin profile path pre-stages (display hint only) */
  boardCount: number;
  migEnabled: boolean;
  migDeviceDisabled: number[];
  onChange: (migEnabled: boolean, migDeviceDisabled: number[]) => void;
}

/**
 * MIG capability declaration (Phase C): the pool's MIG mode plus per-board
 * MIG-off overrides — the mixed-node shape. The carve surface itself ships
 * as the chart-managed mig-profiles-<id> partition table and is displayed
 * read-only: capability declaration, not geometry editing.
 */
const MigConfigPanel: React.FC<Props> = ({
  profileId, boardCount, migEnabled, migDeviceDisabled, onChange,
}) => {
  const table = useMigProfiles(migEnabled ? profileId : null);
  const isDisabled = (board: number) => migDeviceDisabled.includes(board);

  const toggleBoard = (board: number, migOn: boolean) => {
    if (migOn) {
      onChange(migEnabled, migDeviceDisabled.filter((b) => b !== board));
    } else {
      onChange(migEnabled, [...migDeviceDisabled, board].sort((a, b) => a - b));
    }
  };

  return (
    <Card>
      <CardTitle>MIG Capability</CardTitle>
      <CardBody>
        <HelperText>
          <HelperTextItem>
            Declares the pool&apos;s MIG capability: boards serve whole-GPU claims or
            dynamic-MIG carves, never both. Carve-at-claim publishes MIG devices only
            while claims hold them — nothing is pre-staged.
          </HelperTextItem>
        </HelperText>
        <FormGroup fieldId="mig-mode" style={{ marginTop: '0.75rem' }}>
          <Switch
            id="mig-mode"
            label={migEnabled ? 'MIG capable pool' : 'MIG off (whole boards only)'}
            isChecked={migEnabled}
            onChange={(_e, checked) => {
              // Flipping the pool default clears stale per-board overrides.
              onChange(checked, checked ? migDeviceDisabled : []);
            }}
          />
        </FormGroup>

        {migEnabled && (
          <>
            <Title headingLevel="h4" style={{ marginTop: '1rem' }}>
              MIG-capable boards (uncheck to force a board MIG-off)
            </Title>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', marginTop: '0.5rem' }}>
              {Array.from({ length: boardCount }, (_, board) => (
                <Checkbox
                  key={board}
                  id={`mig-off-${board}`}
                  label={`Board ${board}`}
                  isChecked={!isDisabled(board)}
                  onChange={(_e, checked) => toggleBoard(board, checked)}
                />
              ))}
            </div>
            <HelperText style={{ marginTop: '0.5rem' }}>
              <HelperTextItem>
                Checked boards carve MIG on demand; unchecked boards are forced MIG-off and
                publish whole devices only (the mixed-node shape).
              </HelperTextItem>
            </HelperText>

            {table.length > 0 && (
              <>
                <Title headingLevel="h4" style={{ marginTop: '1.25rem' }}>
                  Carve surface ({profileId} partition table — chart-managed, read-only)
                </Title>
                <table className="pf-v6-c-table pf-m-compact" style={{ marginTop: '0.5rem', fontSize: '0.9rem' }}>
                  <thead>
                    <tr>
                      <th>Profile</th>
                      <th>Memory</th>
                      <th>Per board</th>
                    </tr>
                  </thead>
                  <tbody>
                    {table.map((p: MigProfileInfo) => (
                      <tr key={p.name}>
                        <td>{p.name}</td>
                        <td>{(p.memoryMB / 1024).toFixed(2)} GiB</td>
                        <td>{p.instances} × {p.name}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </>
        )}
      </CardBody>
    </Card>
  );
};

export default MigConfigPanel;

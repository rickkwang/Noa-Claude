// @ts-nocheck
import React, { useEffect } from 'react';
import { logEvent } from 'src/services/analytics/index.js';
import { Box, Link, Newline, Text } from '../ink.js';
import { logForDebugging } from '../utils/debug.js';
import { gracefulShutdownSync } from '../utils/gracefulShutdown.js';
import { updateSettingsForSource } from '../utils/settings/settings.js';
import { PRODUCT_HELP_URL } from '../constants/docs.js';
import { Select } from './CustomSelect/index.js';
import { Dialog } from './design-system/Dialog.js';
type Props = {
  onAccept(): void;
  /** Mid-session entry: declining keeps the session running instead of exiting. */
  onDecline?(): void;
};
export function BypassPermissionsModeDialog({
  onAccept,
  onDecline
}: Props) {
  useEffect(() => {
    logEvent("tengu_bypass_permissions_mode_dialog_shown", {});
  }, []);
  function onChange(value: 'accept' | 'decline') {
    if (value === 'accept') {
      logEvent("tengu_bypass_permissions_mode_dialog_accept", {});
      const {
        error
      } = updateSettingsForSource("userSettings", {
        skipDangerousModePermissionPrompt: true
      });
      if (error) {
        logForDebugging(`Bypass consent was accepted but could not be saved to user settings, so it will be asked again: ${error.message}`, {
          level: 'warn'
        });
      }
      onAccept();
    } else if (onDecline) {
      onDecline();
    } else {
      gracefulShutdownSync(1);
    }
  }
  const options = [{
    label: onDecline ? "No, use default mode" : "No, exit",
    value: "decline"
  }, {
    label: "Yes, I accept",
    value: "accept"
  }];
  return <Dialog title="WARNING: Noa Claude running in Bypass Permissions mode" color="error" onCancel={onDecline ?? (() => gracefulShutdownSync(0))}>
      <Box flexDirection="column" gap={1}>
        <Text>In Bypass Permissions mode, Noa Claude will not ask for your approval before running potentially dangerous commands.<Newline />This mode should only be used in a sandboxed container/VM that has restricted internet access and can easily be restored if damaged.</Text>
        <Text>By proceeding, you accept all responsibility for actions taken while running in Bypass Permissions mode.</Text>
        <Link url={PRODUCT_HELP_URL} />
      </Box>
      <Select options={options} onChange={value => onChange(value as 'accept' | 'decline')} />
    </Dialog>;
}

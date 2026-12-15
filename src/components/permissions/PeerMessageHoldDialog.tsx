import * as React from 'react';
import { useState } from 'react';
import { BaseText, Box, Text } from 'src/ink.js';
import { useTerminalSize } from '../../hooks/useTerminalSize.js';
import { useRegisterKeybindingContext } from '../../keybindings/KeybindingContext.js';
import { useKeybinding } from '../../keybindings/useKeybinding.js';
import { useShortcutDisplay } from '../../keybindings/useShortcutDisplay.js';
import { describePeerSender, holdCanDeliver, HOLD_REASONS, type HeldPeerMessage, setPeerAlwaysDeliver, setPeerAlwaysDeliverEverywhere } from '../../utils/udsMessaging.js';
import { Select } from '../CustomSelect/select.js';
import { PermissionDialog } from './PermissionDialog.js';

// A message from another session that waits for the user because the two
// sessions differ in permission class (or the user set crossSessionInbound to
// "hold"). Only the approved text reaches the model.
export function PeerMessageHoldDialog({ message, onResolve }: {
  message: HeldPeerMessage;
  onResolve: (approve: boolean) => void;
}): React.ReactNode {
  const [view, setView] = useState<'held' | 'always' | 'everywhere'>('held');
  const { columns } = useTerminalSize();
  const alwaysShortcut = useShortcutDisplay('heldMessage:alwaysDeliver', 'HeldMessage', 'ctrl+x a');
  const canAlways = holdCanDeliver(message.cause);
  useRegisterKeybindingContext('HeldMessage', view === 'held' && canAlways);
  useKeybinding('heldMessage:alwaysDeliver', () => setView('always'), { context: 'HeldMessage', isActive: view === 'held' && canAlways });
  const rule = <Text color="subtle">{'╌'.repeat(Math.max(columns, 1))}</Text>;
  const lines = message.body.split('\n');

  if (view === 'always') {
    return <PermissionDialog title="Always deliver held messages?" color="warning" titleColor="warning">
        <Box flexDirection="column" gap={1}>
          <Text>This message is from {describePeerSender(message)}.</Text>
          <Text>Messages will reach Claude without your review, and some modes edit files or run commands without asking. A session that has read something malicious could pass instructions on.</Text>
          <Text>You can turn it off in /config.</Text>
          <Select key="always" hideIndexes options={[
          { label: 'No, go back', value: 'back' },
          { label: 'Yes, in this session, from any program running as you on this computer', value: 'session' },
          { label: 'Yes, in every session on this computer, from any sender ›', value: 'everywhere' },
        ]} onChange={(value: string) => value === 'session' ? setPeerAlwaysDeliver(true) : setView(value === 'everywhere' ? 'everywhere' : 'held')} onCancel={() => setView('held')} />
          <Text dimColor>esc to go back</Text>
        </Box>
      </PermissionDialog>;
  }
  if (view === 'everywhere') {
    return <PermissionDialog title="Always deliver in every session on this computer?" color="warning" titleColor="warning">
        <Box flexDirection="column" gap={1}>
          <Text>Messages from any sender on this computer will reach Claude without your review, now and in new sessions. That includes sessions that run commands without asking. Yes also delivers messages held in your other open sessions.</Text>
          <Text>You can turn it off in /config.</Text>
          <Select key="everywhere" hideIndexes options={[
          { label: 'No, go back', value: 'back' },
          { label: 'Yes, deliver held messages now and from now on', value: 'yes' },
        ]} onChange={(value: string) => value === 'yes' ? setPeerAlwaysDeliverEverywhere() : setView('always')} onCancel={() => setView('always')} />
          <Text dimColor>esc to go back</Text>
        </Box>
      </PermissionDialog>;
  }
  return <PermissionDialog title="Held message from another session" color="warning" titleColor="warning" innerPaddingX={0}>
      <Box flexDirection="column">
        <Box flexDirection="column" paddingX={1} gap={1} marginTop={1}>
          <Text>Another Claude session sent a message: from {describePeerSender(message)}</Text>
          <Text dimColor>{HOLD_REASONS[message.reason][0]}</Text>
          <Text dimColor>Message body (this is what will be delivered):</Text>
        </Box>
        {rule}
        <Box flexDirection="column" paddingX={1}>
          {lines.length === 1 ? <Text>{message.body}</Text> : lines.map((line, i) => <Text key={i}><BaseText dim>│</BaseText> {line}</Text>)}
        </Box>
        {rule}
        <Box flexDirection="column" paddingX={1}>
          <Text dimColor>To deliver by default, see /config.</Text>
          <Select key="held" hideIndexes options={[
          { label: 'Deny — drop it and tell the sender it was declined', value: 'no' },
          { label: 'Deliver this message to Claude', value: 'yes' },
        ]} onChange={(value: string) => onResolve(value === 'yes')} onCancel={() => onResolve(false)} />
          <Box marginTop={1}>
            <Text dimColor>{canAlways ? `${alwaysShortcut} to always deliver › · ` : ''}esc to cancel</Text>
          </Box>
        </Box>
      </Box>
    </PermissionDialog>;
}

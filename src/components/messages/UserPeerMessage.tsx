import type { TextBlockParam } from '@anthropic-ai/sdk/resources/index.mjs';
import figures from 'figures';
import * as React from 'react';
import { Box, Text } from '../../ink.js';
import { useShortcutDisplay } from '../../keybindings/useShortcutDisplay.js';
import { isFullscreenEnvEnabled } from '../../utils/fullscreen.js';

const PEER_RE = /<cross-session-message from="([^"]+)"(?: from-name="([^"]*)")?[^>]*>\n([\s\S]*?)\n<\/cross-session-message>/;
const STATUS_RE = /^\[Cross-session delivery notice\] Your (?:held )?message to another session was (held|not approved|refused|approved|declined|\w+)\b[^(]*\(recipient: ([^;]+);/;
const STATUS_WORDS: Record<string, string> = { 'not approved': 'expired', approved: 'delivered' };
const NO_IDLE_RE = /^\[Cross-session idle notice\] No idle signal (will arrive|arrived) from "([\s\S]*?)"/;
const IDLE_RE = /^\[Cross-session idle notice\] "([\s\S]*?)", which you asked to be notified about, (?:is idle now — it finished a turn at ([^.]+)\.(?: Its harness reports: «([\s\S]*)»\.)? This is an automated|ended before)/;

// The delivery status a recipient reported, as the sender's transcript words it.
const STATUS_ROWS: Record<string, [string, string]> = {
  held: ['held by the receiving session', "Claude in that session hasn't seen it. The usual cause is that the two sessions are in different permission modes: a terminal session then asks for approval there, but the desktop app and non-interactive sessions can't ask, so there the message expires undelivered unless the modes come to match. A session can also be set to hold every message."],
  declined: ['denied', "The recipient's user declined it; it was not delivered."],
  delivered: ['released after approval', 'It was approved and released to that session (final delivery is up to their queue).'],
  expired: ['expired', 'It was held for approval and nobody answered; it was not delivered.'],
  dropped: ['dropped', "That session dropped it at its inbox (rate limit, duplicate or full queue); it was not delivered."],
  refused: ['refused', 'That session does not accept messages from other sessions; it was not delivered.'],
};

// A note about cross-session traffic: delivery and idle notices here, held
// and released messages in the receiving session.
export function PeerNoteRow({ addMargin, text, warning }: { addMargin: boolean; text: string; warning: boolean }): React.ReactNode {
  return <Box flexDirection="row" marginTop={addMargin ? 1 : 0} width="100%">
      <Box minWidth={2}>
        <Text color={warning ? 'warning' : undefined} dimColor={!warning}>∷</Text>
      </Box>
      <Text dimColor italic>{text}</Text>
    </Box>;
}

function noticeRow(text: string, peerName: string | undefined): { text: string; warning: boolean } | undefined {
  const status = STATUS_RE.exec(text);
  if (status) {
    const [, phrase, to] = status;
    const raw = STATUS_WORDS[phrase!] ?? phrase!;
    const [word, detail] = STATUS_ROWS[raw] ?? [raw, ''];
    return { text: `Cross-session message ${word} (recipient: ${peerName ? `@${peerName}` : to}).${detail && ` ${detail}`}`, warning: true };
  }
  const noIdle = NO_IDLE_RE.exec(text);
  if (noIdle) {
    const [, when, name] = noIdle;
    return { text: when === 'will arrive' ? `${name} will not send an idle notice: it does not accept requests from other sessions.` : `No idle notice from ${name} within a day; the idle subscription expired.`, warning: false };
  }
  const idle = IDLE_RE.exec(text);
  if (idle) {
    const [, name, at, reply] = idle;
    return {
      text: at ? `${name} is idle — finished a turn at ${at}${reply ? ` · «${reply}»` : ''}` : `${name} exited before going idle; it will not process further messages at that address.`,
      warning: false,
    };
  }
  return undefined;
}

// A message from another session: one collapsed row, the whole body when expanded
// (clicked in fullscreen, or in the transcript view).
// The model still receives the full text.
export function UserPeerMessage({ addMargin, param, expanded, peerName }: { addMargin: boolean; param: TextBlockParam; expanded: boolean; peerName?: string }): React.ReactNode {
  const expandShortcut = useShortcutDisplay('app:toggleTranscript', 'Global', 'ctrl+o');
  const match = PEER_RE.exec(param.text);
  if (!match) {
    const row = noticeRow(param.text, peerName);
    return <PeerNoteRow addMargin={addMargin} text={row?.text ?? param.text.split('\n')[0]!} warning={row?.warning ?? true} />;
  }
  const [, from, name, body = ''] = match;
  const sender = name || from;
  if (expanded) {
    return <Box flexDirection="column" marginTop={addMargin ? 1 : 0}>
        <Text color="ansi256(37)">@ {sender}{figures.pointer}</Text>
        <Box paddingLeft={2}><Text>{body}</Text></Box>
      </Box>;
  }
  return <Box marginTop={addMargin ? 1 : 0}>
      <Text dimColor wrap="truncate-end">
        › Message from @{sender}<Text italic>: {body.split('\n')[0]}</Text> ({isFullscreenEnvEnabled() ? 'click or ' : ''}{expandShortcut} to expand)
      </Text>
    </Box>;
}

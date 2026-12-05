// @ts-nocheck
import React from 'react';
import { Ansi, Text } from '../../ink.js';
import { convertLeadingTabsToSpaces } from '../../utils/file.js';
type Props = {
  code: string;
  filePath: string;
  dim?: boolean;
  skipColoring?: boolean;
};

// Plain rendering used when native-ts/color-diff produced no lines.
export function HighlightedCodeFallback(t0: Props) {
  const {
    code,
    dim: t1
  } = t0;
  const dim = t1 === undefined ? false : t1;
  return (
    <Text dimColor={dim}>
      <Ansi>{convertLeadingTabsToSpaces(code)}</Ansi>
    </Text>
  );
}

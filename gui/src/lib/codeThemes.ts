export interface CodeThemeColors {
  keyword: string;
  string: string;
  number: string;
  type: string;
  title: string;
  builtIn: string;
  attr: string;
  variable: string;
  tag: string;
  meta: string;
  comment: string;
  commentStyle?: 'normal' | 'italic';
}

export interface CodeThemeDefinition {
  id: string;
  label: string;
  variant: 'light' | 'dark' | 'both';
  light?: CodeThemeColors;
  dark?: CodeThemeColors;
}

export const DEFAULT_CODE_THEME_ID = 'codex';

type PaletteTuple = readonly [
  keyword: string, string: string, number: string, type: string,
  title: string, builtIn: string, attr: string, variable: string,
  tag: string, meta: string, comment: string, commentStyle: 'normal' | 'italic',
];

type ThemeRow = readonly [
  id: string,
  label: string,
  variant: 'light' | 'dark' | 'both',
  light?: PaletteTuple | null,
  dark?: PaletteTuple | null,
];

function unpack(p: PaletteTuple | null | undefined): CodeThemeColors | undefined {
  if (!p) return undefined;
  return {
    keyword: p[0], string: p[1], number: p[2], type: p[3],
    title: p[4], builtIn: p[5], attr: p[6], variable: p[7],
    tag: p[8], meta: p[9], comment: p[10], commentStyle: p[11],
  };
}

const RAW_THEMES: readonly ThemeRow[] = [
  ['codex', 'Codex', 'both', ['#FF5F38', '#00C853', '#FF5F38', '#D28E73', 'var(--text-primary)', 'var(--text-primary)', 'var(--text-primary)', 'var(--text-primary)', 'var(--text-primary)', 'var(--text-primary)', '#939391', 'normal'], ['#FF5F38', '#00C853', '#D28E73', '#D28E73', 'var(--text-primary)', 'var(--text-primary)', 'var(--text-primary)', 'var(--text-primary)', 'var(--text-primary)', 'var(--text-primary)', '#B2B2B0', 'normal']],
  ['claude-light', 'Claude Light', 'light', ['#8100C2', '#008000', '#007F80', '#B24A00', '#0051C2', '#B24A00', '#BD0F1E', '#B84F05', '#B80A18', '#6E7687', '#6E7687', 'normal']],
  ['claude-dark', 'Claude Dark', 'dark', null, ['#CC7BF4', '#9BE963', '#5EEDED', '#FBAD60', '#70B8FF', '#FBAD60', '#F0757F', '#F7AB5F', '#F47B85', '#818898', '#818898', 'normal']],
  ['github-dark', 'GitHub Dark', 'dark', null, ['#FF7B72', '#A5D6FF', '#79C0FF', '#FFA657', '#D2A8FF', '#79C0FF', '#79C0FF', '#FFA657', '#7EE787', '#8B949E', '#8B949E', 'italic']],
  ['github-light', 'GitHub Light', 'light', ['#CF222E', '#0A3069', '#0550AE', '#953800', '#8250DF', '#0550AE', '#0550AE', '#953800', '#116329', '#6E7781', '#6E7781', 'italic']],
  ['dracula', 'Dracula', 'dark', null, ['#FF79C6', '#F1FA8C', '#BD93F9', '#8BE9FD', '#50FA7B', '#8BE9FD', '#50FA7B', '#F8F8F2', '#FF79C6', '#6272A4', '#6272A4', 'italic']],
  ['one-dark', 'One Dark', 'dark', null, ['#C678DD', '#98C379', '#D19A66', '#E5C07B', '#61AFEF', '#E5C07B', '#D19A66', '#E06C75', '#E06C75', '#5C6370', '#5C6370', 'italic']],
  ['one-light', 'One Light', 'light', ['#A626A4', '#50A14F', '#986801', '#C18401', '#4078F2', '#C18401', '#986801', '#E45649', '#E45649', '#A0A1A7', '#A0A1A7', 'italic']],
  ['catppuccin-mocha', 'Catppuccin Mocha', 'dark', null, ['#CBA6F7', '#A6E3A1', '#FAB387', '#F9E2AF', '#89B4FA', '#F38BA8', '#89B4FA', '#CDD6F4', '#89B4FA', '#7F849C', '#6C7086', 'italic']],
  ['catppuccin-latte', 'Catppuccin Latte', 'light', ['#8839EF', '#40A02B', '#FE640B', '#DF8E1D', '#1E66F5', '#D20F39', '#1E66F5', '#4C4F69', '#1E66F5', '#8C8FA1', '#9CA0B0', 'italic']],
  ['nord', 'Nord', 'dark', null, ['#81A1C1', '#A3BE8C', '#B48EAD', '#8FBCBB', '#88C0D0', '#81A1C1', '#8FBCBB', '#D8DEE9', '#81A1C1', '#616E88', '#616E88', 'italic']],
  ['monokai', 'Monokai', 'dark', null, ['#F92672', '#E6DB74', '#AE81FF', '#66D9EF', '#A6E22E', '#66D9EF', '#A6E22E', '#F8F8F2', '#F92672', '#75715E', '#75715E', 'italic']],
  ['tokyo-night', 'Tokyo Night', 'dark', null, ['#BB9AF7', '#9ECE6A', '#FF9E64', '#2AC3DE', '#7AA2F7', '#7DCFFF', '#73DACA', '#C0CAF5', '#F7768E', '#565F89', '#565F89', 'italic']],
  ['solarized-light', 'Solarized Light', 'light', ['#859900', '#2AA198', '#D33682', '#B58900', '#268BD2', '#CB4B16', '#268BD2', '#657B83', '#268BD2', '#93A1A1', '#93A1A1', 'italic']],
  ['solarized-dark', 'Solarized Dark', 'dark', null, ['#859900', '#2AA198', '#D33682', '#B58900', '#268BD2', '#CB4B16', '#268BD2', '#839496', '#268BD2', '#586E75', '#586E75', 'italic']],
  ['everforest-dark', 'Everforest Dark', 'dark', null, ['#E67E80', '#A7C080', '#D699B6', '#DBBC7F', '#7FBBB3', '#E69875', '#DBBC7F', '#D3C6AA', '#E67E80', '#859289', '#859289', 'italic']],
  ['everforest-light', 'Everforest Light', 'light', ['#F85552', '#8DA101', '#DF69BA', '#DFA000', '#3A94C5', '#F57D26', '#DFA000', '#5C6A72', '#F85552', '#939F91', '#939F91', 'italic']],
  ['rose-pine', 'Rosé Pine', 'dark', null, ['#31748F', '#F6C177', '#C4A7E7', '#9CCFD8', '#EBBCBA', '#EB6F92', '#C4A7E7', '#E0DEF4', '#9CCFD8', '#6E6A86', '#6E6A86', 'italic']],
  ['rose-pine-dawn', 'Rosé Pine Dawn', 'light', ['#286983', '#EA9D34', '#907AA9', '#56949F', '#D7827E', '#B4637A', '#907AA9', '#575279', '#56949F', '#9893A5', '#9893A5', 'italic']],
  ['ayu-dark', 'Ayu Dark', 'dark', null, ['#FF8F40', '#AAD94C', '#D2A6FF', '#59C2FF', '#FFB454', '#F29668', '#FFB454', '#BFBDB6', '#39BAE6', '#ACB6BF', '#636A72', 'italic']],
  ['night-owl', 'Night Owl', 'dark', null, ['#C792EA', '#ECC48D', '#F78C6C', '#FFCB8B', '#82AAFF', '#7FDBCA', '#ADD17B', '#D6DEEB', '#7FDBCA', '#637777', '#637777', 'italic']],
  ['material', 'Material', 'dark', null, ['#C792EA', '#C3E88D', '#F78C6C', '#FFCB6B', '#82AAFF', '#89DDFF', '#FFCB6B', '#EEFFFF', '#F07178', '#546E7A', '#546E7A', 'italic']],
  ['vscode-plus', 'VS Code Plus', 'both', ['#0000FF', '#A31515', '#098658', '#267F99', '#795E26', '#001080', '#E50000', '#001080', '#800000', '#AF00DB', '#008000', 'normal'], ['#569CD6', '#CE9178', '#B5CEA8', '#4EC9B0', '#DCDCAA', '#9CDCFE', '#9CDCFE', '#9CDCFE', '#569CD6', '#C586C0', '#6A9955', 'normal']],
  ['xcode', 'Xcode', 'both', ['#AD3DA4', '#D12F1B', '#272AD8', '#4B21B0', '#3E8087', '#703DAA', '#804FB8', '#262626', '#4B21B0', '#643820', '#5D6C79', 'normal'], ['#FC5FA3', '#FC6A5D', '#D0BF69', '#D0A8FF', '#67B7A4', '#A167E6', '#9EF1DD', '#DFDFE0', '#D0A8FF', '#FD8F3F', '#6C7986', 'normal']],
];

export const CODE_THEMES: CodeThemeDefinition[] = RAW_THEMES.map(([id, label, variant, light, dark]) => ({
  id,
  label,
  variant,
  ...(light ? { light: unpack(light) } : {}),
  ...(dark ? { dark: unpack(dark) } : {}),
}));

export function getCodeThemeOptions(variant: 'light' | 'dark'): [string, string][] {
  return CODE_THEMES.filter((theme) => theme.variant === 'both' || theme.variant === variant).map((theme) => [
    theme.id,
    theme.label,
  ]);
}

export function resolveCodeTheme(
  codeThemeId: string | undefined,
  variant: 'light' | 'dark',
): { id: string; colors: CodeThemeColors } {
  const match = codeThemeId
    ? CODE_THEMES.find((theme) => theme.id === codeThemeId && (theme.variant === 'both' || theme.variant === variant))
    : undefined;
  const resolved = match ?? CODE_THEMES[0]!;
  const fallback = CODE_THEMES[0]!;
  const colors = (variant === 'dark' ? resolved.dark : resolved.light) ?? (variant === 'dark' ? fallback.dark! : fallback.light!);
  return { id: resolved.id, colors };
}

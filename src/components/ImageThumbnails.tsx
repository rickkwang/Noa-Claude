import * as React from 'react';
import { useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTerminalSize } from '../hooks/useTerminalSize.js';
import { AlternateScreenContext } from '../ink/components/AlternateScreen.js';
import { scrollIntoView } from '../ink/components/ScrollBox.js';
import type { DOMElement } from '../ink/dom.js';
import { allocateImageId, getTerminalImageSupport, imagePlaceholderLines, MAX_IMAGE_CELLS, putTerminalImage, removeTerminalImage, subscribeTerminalImageSupport, type TerminalImageSupport } from '../ink/terminal-images.js';
import { Box, type ClickEvent, RawAnsi, Text } from '../ink.js';
import { areImageThumbnailsEnabled } from '../utils/fullscreen.js';
import { fitImageToCells, getCachedThumbnail, getImageSize, type PixelSize, renderThumbnail } from '../utils/imageThumbnail.js';
import { logForDebugging } from '../utils/debug.js';

/** Images drawn for a collapsed group; the transcript view shows them all. */
export const MAX_GROUP_THUMBNAILS = 3;
const THUMBNAIL_ROWS = 8;
// Rows an enlarged image leaves for the prompt and surrounding messages.
const ENLARGED_ROW_MARGIN = 12;

type Props = {
  /** Base64 image sources. */
  images: string[];
  /** Start enlarged, as the transcript view does. */
  enlarged?: boolean;
  /** Draw only this many, the latest ones, and count the rest. */
  limit?: number;
};

/** Base64 sources of the image blocks in message or tool result content. */
export function getImageSources(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap(block => block?.type === 'image' && block.source?.type === 'base64' && typeof block.source.data === 'string' ? [block.source.data] : []);
}

/** Base64 sources of the images a tool returned. */
export function getToolResultImages(message: { type: string; message?: { content: unknown } } | undefined): string[] {
  const content = message?.type === 'user' ? message.message?.content : undefined;
  if (!Array.isArray(content)) return [];
  return content.flatMap(block => block?.type === 'tool_result' ? getImageSources(block.content) : []);
}

/** A wrapping row of image thumbnails; click one to enlarge or shrink it. */
export function ImageThumbnails({
  images,
  enlarged = false,
  limit = Infinity
}: Props): React.ReactNode {
  const support = useSyncExternalStore(subscribeTerminalImageSupport, getTerminalImageSupport);
  // Exports render the same messages to text, where the cells would be garbage.
  const onScreen = useContext(AlternateScreenContext);
  if (!onScreen || !support || images.length === 0 || !areImageThumbnailsEnabled()) return null;
  const hidden = Math.max(0, images.length - limit);
  return <Box flexDirection="column" marginLeft={2}>
      <Box flexDirection="row" flexWrap="wrap">
        {images.slice(hidden).map((data, index) => <ImageThumbnail key={hidden + index} data={data} support={support} startEnlarged={enlarged} />)}
      </Box>
      {hidden > 0 && <Text color="inactive">… +{hidden} {hidden === 1 ? 'image' : 'images'}</Text>}
    </Box>;
}

function ImageThumbnail({
  data,
  support,
  startEnlarged
}: {
  data: string;
  support: TerminalImageSupport;
  startEnlarged: boolean;
}): React.ReactNode {
  const size = getImageSize(data);
  return size ? <SizedThumbnail data={data} size={size} support={support} startEnlarged={startEnlarged} /> : null;
}

function SizedThumbnail({
  data,
  size,
  support,
  startEnlarged
}: {
  data: string;
  size: PixelSize;
  support: TerminalImageSupport;
  startEnlarged: boolean;
}): React.ReactNode {
  const {
    columns,
    rows: terminalRows
  } = useTerminalSize();
  const [enlarged, setEnlarged] = useState(startEnlarged);
  const [id] = useState(allocateImageId);
  const {
    cellWidth,
    cellHeight
  } = support;
  // Three thumbnails fit side by side.
  const maxCols = enlarged ? columns - 4 : Math.floor((columns - 8) / 3);
  const maxRows = enlarged ? Math.max(THUMBNAIL_ROWS, terminalRows - ENLARGED_ROW_MARGIN) : THUMBNAIL_ROWS;
  const {
    cols,
    rows
  } = fitImageToCells(size, {
    width: cellWidth,
    height: cellHeight
  }, clampCells(maxCols), clampCells(maxRows));
  const boxWidth = clampCells(maxCols) * cellWidth;
  const boxHeight = clampCells(maxRows) * cellHeight;
  const [rendered, setRendered] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  // Until the new size is ready, the previous rendering is stretched to fit.
  const png = getCachedThumbnail(data, {
    width: boxWidth,
    height: boxHeight
  }) ?? rendered;
  useEffect(() => {
    let live = true;
    renderThumbnail(data, {
      width: boxWidth,
      height: boxHeight
    }, () => live).then(result => {
      if (live) setRendered(result);
    }, error => {
      logForDebugging(`Could not make a thumbnail: ${error}`);
      if (live) setFailed(true);
    });
    return () => {
      live = false;
    };
  }, [data, boxWidth, boxHeight]);
  // Layout effects run before the frame is drawn, so the image and the cells
  // that show it reach the terminal together.
  useLayoutEffect(() => {
    if (png) putTerminalImage(id, png, cols, rows);
  }, [id, png, cols, rows]);
  useLayoutEffect(() => () => removeTerminalImage(id), [id]);
  const boxRef = useRef<DOMElement>(null);
  const shownEnlarged = useRef(enlarged);
  useLayoutEffect(() => {
    if (shownEnlarged.current === enlarged) return;
    shownEnlarged.current = enlarged;
    if (boxRef.current) scrollIntoView(boxRef.current);
  }, [enlarged]);
  const lines = png ? imagePlaceholderLines(id, cols, rows) : [];
  return <Box ref={boxRef} noSelect borderStyle="round" borderColor="inactive" width={cols + 2} height={rows + 2} flexShrink={0} onClick={(event: ClickEvent) => {
    event.stopImmediatePropagation();
    setEnlarged(value => !value);
  }}>
      {failed && !png ? <Text dimColor wrap="truncate">No preview</Text> : <RawAnsi lines={lines} width={cols} />}
    </Box>;
}

function clampCells(value: number): number {
  return Math.min(MAX_IMAGE_CELLS, Math.max(1, value));
}

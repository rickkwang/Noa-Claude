// @ts-nocheck
import * as React from 'react';
import { pathToFileURL } from 'url';
import Link from '../../ink/components/Link.js';
import { supportsHyperlinks } from '../../ink/supports-hyperlinks.js';
import { Box, Text } from '../../ink.js';
import { getStoredImagePath } from '../../utils/imageStore.js';
import { ImageThumbnails } from '../ImageThumbnails.js';
import { MessageResponse } from '../MessageResponse.js';
type Props = {
  imageId?: number;
  addMargin?: boolean;
  /** Base64 image data, drawn as a thumbnail where the terminal supports it. */
  source?: string;
  isTranscriptMode?: boolean;
};

/**
 * Renders an image attachment in user messages.
 * Shows as a clickable link if the image is stored and terminal supports hyperlinks.
 * Uses MessageResponse styling to appear connected to the message above,
 * unless addMargin is true (image starts a new user turn without text).
 */
export function UserImageMessage({
  imageId,
  addMargin,
  source,
  isTranscriptMode
}: Props) {
  const label = imageId ? `[Image #${imageId}]` : "[Image]";
  const imagePath = imageId ? getStoredImagePath(imageId) : null;
  const [hovered, setHovered] = React.useState(false);
  const content = imagePath && supportsHyperlinks() ? <Box alignSelf="flex-start" onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}><Link url={pathToFileURL(imagePath).href}><Text underline={hovered}>{label}</Text></Link></Box> : <Text>{label}</Text>;
  return <Box flexDirection="column" marginTop={addMargin ? 1 : 0}>
      {addMargin ? content : <MessageResponse>{content}</MessageResponse>}
      {source !== undefined && <ImageThumbnails images={[source]} enlarged={isTranscriptMode} />}
    </Box>;
}

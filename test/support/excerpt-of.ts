/** The excerpt the host writes for the JSON a digest script returned: the script gives parts, never the finished text. */
import { buildExcerpt } from '../../act/excerpt-parts.js';

export const excerptOf = (json: string): string => buildExcerpt((JSON.parse(json) as { parts?: unknown }).parts);

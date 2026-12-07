import * as React from 'react';
import Box from '@mui/material/Box';
import Link from '@mui/material/Link';
import PauseIcon from '@mui/icons-material/Pause';
import { isSiteAsk } from '../../act/pause-ask.js';
import { addressParts } from '../../act/site-address.js';
import { ARM_MS, needsHold, wordPostAsk, wordSiteAsk, type PostAsk, type SiteAsk } from '../../act/site-step.js';
import { HostRows } from './HostRows.js';
import { SiteAnswerButton } from './SiteAnswerButton.js';
import { useAnswersInView } from './answersInView.js';
import { answerPause } from './payPause.js';

/**
 * The card for a move to another site or a post: the app's words, the whole address, and only the answers the ask
 * offers. Nothing here comes from a page. The yes waits its moment like the pay card's.
 */
export function SiteCard({ pause }: { pause: (SiteAsk | PostAsk) & { id: string } }): React.JSX.Element {
  const words = isSiteAsk(pause) ? wordSiteAsk(pause) : wordPostAsk(pause);
  const [armed, setArmed] = React.useState(false);
  const answers = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const timer = setTimeout(() => setArmed(true), ARM_MS);
    return () => clearTimeout(timer);
  }, []);
  useAnswersInView(answers);
  const address = isSiteAsk(pause) ? addressParts(pause.url, pause.site) : null;
  const yes = words.answers.find((a) => a.answer === 'continue' || a.answer === 'read');
  const others = words.answers.filter((a) => a !== yes && a.answer !== 'stop');
  return (
    <Box data-assistant-pause={isSiteAsk(pause) ? `site-${pause.kind}` : 'post'} role="alert" tabIndex={-1} sx={{ border: 1, borderColor: 'warning.main', borderRadius: 2, p: 1.5, display: 'flex', flexDirection: 'column', gap: 1.25, outline: 'none', '&:focus-visible': { boxShadow: (theme) => `0 0 0 2px ${theme.palette.warning.main}` } }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <PauseIcon sx={{ fontSize: 18, color: 'warning.main' }} />
        <Box data-assistant-pause-title="" sx={{ fontSize: 14, fontWeight: 700 }}>{words.title}</Box>
      </Box>
      <Box data-assistant-pause-body="" sx={{ fontSize: 13, wordBreak: 'break-word' }}>{words.body}</Box>
      {words.moves ? <HostRows from={words.moves.from} to={words.moves.to} /> : null}
      {address ? (
        <Box data-assistant-pause-address="" sx={{ fontSize: 12.5, wordBreak: 'break-all', fontFamily: 'monospace' }}>
          {address.before}
          <Box component="b" data-assistant-pause-site="" sx={{ fontWeight: 800 }}>{address.bold}</Box>
          {address.after}
          {address.query ? <Box component="div">{address.query}</Box> : null}
        </Box>
      ) : null}
      {words.lines.map((line, i) => (
        <Box key={line} data-assistant-pause-line="" sx={{ fontSize: 12.5, ...(i === 0 && line.startsWith('You are signed in') ? { color: 'warning.main', fontWeight: 600 } : {}) }}>{line}</Box>
      ))}
      <Box ref={answers} data-assistant-pause-answers="" sx={{ display: 'flex', flexDirection: 'column', gap: 1.25 }}>
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
          {yes ? <SiteAnswerButton primary answer={yes.answer} label={yes.label} armed={armed} hold={isSiteAsk(pause) && needsHold(pause, yes.answer)} /> : null}
          {others.map((a) => (
            <SiteAnswerButton key={a.answer} answer={a.answer} label={a.label} armed={armed || !needsHold({}, a.answer)} hold={isSiteAsk(pause) && needsHold(pause, a.answer)} />
          ))}
        </Box>
        <Link component="button" type="button" underline="hover" data-assistant-pause-stop="" onClick={() => answerPause('stop')} sx={{ alignSelf: 'center', fontSize: 13, fontWeight: 600 }}>
          Stop the adventure
        </Link>
      </Box>
    </Box>
  );
}

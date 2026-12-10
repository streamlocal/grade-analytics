import tokenGuideGif from '../assets/canvas-token-guide.gif';
import { useId } from 'react';

export const CANVAS_SETTINGS_URL = 'https://saintignatius.instructure.com/profile/settings';

export default function CanvasTokenGuide({ baseUrl, showWalkthrough = true }: { baseUrl?: string; showWalkthrough?: boolean } = {}) {
  const heading = useId();
  let settingsUrl = CANVAS_SETTINGS_URL;
  try {
    const url = new URL('/profile/settings', baseUrl);
    if (url.protocol === 'https:') settingsUrl = url.href;
  } catch { /* Use the school's default Canvas link. */ }
  return <section className="canvas-token-guide" aria-labelledby={heading}>
    <div className="canvas-token-guide-heading">
      <div><span className="settings-kicker">Canvas setup</span><h3 id={heading}>How to get your API token</h3></div>
      <a className="btn" href={settingsUrl} target="_blank" rel="noopener noreferrer">Open Canvas Settings ↗</a>
    </div>
    <ol>
      <li>Sign in to your school’s Canvas. In the left menu, choose <strong>Account</strong>, then <strong>Settings</strong>.</li>
      <li>Scroll to <strong>Approved Integrations</strong> and select <strong>New Access Token</strong>.</li>
      <li>Enter <strong>Grade Analytics</strong> as the purpose and choose a future expiration date and time allowed by your school.</li>
      <li>Click <strong>Generate Token</strong> and copy the full token while it’s visible. Return to Grade Analytics, paste it into the token field, and submit it to verify your connection.</li>
    </ol>
    {showWalkthrough && <figure>
      <img src={tokenGuideGif} alt="Animated walkthrough: scroll through Canvas User Settings to Approved Integrations, click New Access Token, choose the latest allowed expiration, then copy the generated token." loading="lazy" />
      <figcaption>Illustration based on the supplied Canvas settings page. Account details and token values are omitted.</figcaption>
    </figure>}
  </section>;
}

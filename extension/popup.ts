import { TARGET_LANGUAGES } from '../src/shared/types.ts';
import {
  getExtensionApiKey,
  getExtensionOverlayPrefs,
  saveExtensionOverlayPrefs,
  setExtensionApiKey,
} from './storage.ts';

const apiKeyInput = document.getElementById('apiKeyInput') as HTMLInputElement;
const saveKeyBtn = document.getElementById('saveKeyBtn') as HTMLButtonElement;
const targetLangSelect = document.getElementById('targetLangSelect') as HTMLSelectElement;
const autoFetchToggle = document.getElementById('autoFetchToggle') as HTMLInputElement;
const karaokeModeToggle = document.getElementById('karaokeModeToggle') as HTMLInputElement;
const songQueryInput = document.getElementById('songQueryInput') as HTMLInputElement;
const fetchLrcBtn = document.getElementById('fetchLrcBtn') as HTMLButtonElement;
const startLiveBtn = document.getElementById('startLiveBtn') as HTMLButtonElement;
const stopLiveBtn = document.getElementById('stopLiveBtn') as HTMLButtonElement;
const toggleOverlayBtn = document.getElementById('toggleOverlayBtn') as HTMLButtonElement;
const statusMsg = document.getElementById('statusMsg') as HTMLDivElement;

function setStatus(text: string, variant: 'neutral' | 'ok' | 'err' = 'neutral'): void {
  statusMsg.textContent = text;
  statusMsg.className = `status ${variant === 'neutral' ? '' : variant}`;
}

async function initPopup(): Promise<void> {
  for (const lang of TARGET_LANGUAGES) {
    const opt = document.createElement('option');
    opt.value = lang;
    opt.textContent = lang;
    targetLangSelect.appendChild(opt);
  }

  const [savedKey, prefs] = await Promise.all([
    getExtensionApiKey(),
    getExtensionOverlayPrefs(),
  ]);

  if (savedKey) {
    apiKeyInput.value = savedKey;
  }
  targetLangSelect.value = prefs.targetLanguage;
  autoFetchToggle.checked = Boolean(prefs.autoFetchNewSongs);
  karaokeModeToggle.checked = (prefs.pronunciationStyle ?? 'standard') === 'karaoke';
}

saveKeyBtn.addEventListener('click', async () => {
  const key = apiKeyInput.value.trim();
  if (!key) {
    setStatus('Enter a valid Gemini API key.', 'err');
    return;
  }
  await setExtensionApiKey(key);
  setStatus('API key saved locally in chrome.storage.local.', 'ok');
});

targetLangSelect.addEventListener('change', async () => {
  await saveExtensionOverlayPrefs({ targetLanguage: targetLangSelect.value });
  setStatus(`Target language set to ${targetLangSelect.value}.`, 'ok');
});

autoFetchToggle.addEventListener('change', async () => {
  await saveExtensionOverlayPrefs({ autoFetchNewSongs: autoFetchToggle.checked });
  setStatus(
    autoFetchToggle.checked
      ? 'Auto-fetch enabled for new playlist songs.'
      : 'Saved songs reload automatically; new songs wait for click.',
    'ok',
  );
});

karaokeModeToggle.addEventListener('change', async () => {
  const nextStyle = karaokeModeToggle.checked ? 'karaoke' : 'standard';
  await saveExtensionOverlayPrefs({ pronunciationStyle: nextStyle });
  setStatus(
    karaokeModeToggle.checked
      ? 'Karaoke sing-along pronunciation enabled.'
      : 'Standard romanization style restored.',
    'ok',
  );
});

fetchLrcBtn.addEventListener('click', async () => {
  setStatus('Loading saved lyrics or annotating & saving for this song...');
  const res = await chrome.runtime.sendMessage({
    type: 'LYRICLENS_TRIGGER_LRC_SEARCH',
    title: songQueryInput.value.trim(),
    targetLanguage: targetLangSelect.value,
  });
  if (res?.ok) {
    setStatus('Synced lyrics overlay updated on active tab.', 'ok');
  } else {
    setStatus(res?.error || 'Could not reach active tab.', 'err');
  }
});

startLiveBtn.addEventListener('click', async () => {
  setStatus('Starting tabCapture + gemini-3.5-transcribe-live...');
  const res = await chrome.runtime.sendMessage({
    type: 'LYRICLENS_START_LIVE',
    targetLanguage: targetLangSelect.value,
  });
  if (res?.ok) {
    setStatus('Live listening active. Speaker audio remains connected.', 'ok');
  } else {
    setStatus(res?.error || 'Failed to start live capture.', 'err');
  }
});

stopLiveBtn.addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'LYRICLENS_STOP_LIVE' });
  setStatus('Stopped live tab audio capture.', 'neutral');
});

toggleOverlayBtn.addEventListener('click', async () => {
  const res = await chrome.runtime.sendMessage({ type: 'LYRICLENS_INJECT_AND_TOGGLE' });
  if (res?.ok) {
    setStatus('Toggled floating lyrics overlay.', 'ok');
  } else {
    setStatus(res?.error || 'Open a YouTube or music video tab first.', 'err');
  }
});

void initPopup();

import { TARGET_LANGUAGES } from '../src/shared/types.ts';
import { buildBackupFilename } from '../src/shared/backupStore.ts';
import { formatMaskedKeyPreview, maskSecretText } from '../src/shared/secretMask.ts';
import {
  clearAllExtensionLyricsData,
  clearExtensionApiKey,
  exportExtensionBackup,
  getExtensionApiKey,
  getExtensionOverlayPrefs,
  getExtensionStorageStats,
  importExtensionBackup,
  saveExtensionOverlayPrefs,
  setExtensionApiKey,
} from './storage.ts';

const apiKeyInput = document.getElementById('apiKeyInput') as HTMLInputElement;
const saveKeyBtn = document.getElementById('saveKeyBtn') as HTMLButtonElement;
const testKeyBtn = document.getElementById('testKeyBtn') as HTMLButtonElement;
const clearKeyBtn = document.getElementById('clearKeyBtn') as HTMLButtonElement;
const targetLangSelect = document.getElementById('targetLangSelect') as HTMLSelectElement;
const autoFetchToggle = document.getElementById('autoFetchToggle') as HTMLInputElement;
const karaokeModeToggle = document.getElementById('karaokeModeToggle') as HTMLInputElement;
const lrclibOnlyToggle = document.getElementById('lrclibOnlyToggle') as HTMLInputElement;
const songQueryInput = document.getElementById('songQueryInput') as HTMLInputElement;
const fetchLrcBtn = document.getElementById('fetchLrcBtn') as HTMLButtonElement;
const startLiveBtn = document.getElementById('startLiveBtn') as HTMLButtonElement;
const stopLiveBtn = document.getElementById('stopLiveBtn') as HTMLButtonElement;
const toggleOverlayBtn = document.getElementById('toggleOverlayBtn') as HTMLButtonElement;
const exportBackupBtn = document.getElementById('exportBackupBtn') as HTMLButtonElement;
const importBackupBtn = document.getElementById('importBackupBtn') as HTMLButtonElement;
const clearDataBtn = document.getElementById('clearDataBtn') as HTMLButtonElement;
const importBackupInput = document.getElementById('importBackupInput') as HTMLInputElement;
const savedKeyBadge = document.getElementById('savedKeyBadge') as HTMLSpanElement | null;
const storageStatsEl = document.getElementById('storageStats') as HTMLSpanElement;
const statusMsg = document.getElementById('statusMsg') as HTMLDivElement;
let clearConfirmTimer: number | null = null;
let clearConfirmArmed = false;
let savedKeyPreview = '';

function syncApiKeyIndicators(): void {
  const hasKey = Boolean(savedKeyPreview);
  if (savedKeyBadge) {
    savedKeyBadge.textContent = hasKey ? `Saved (${savedKeyPreview})` : 'Not set';
    savedKeyBadge.style.color = hasKey ? '#6ee7b7' : '#8e96a8';
  }
  apiKeyInput.placeholder = hasKey
    ? `Saved (${savedKeyPreview}) — paste new key to replace`
    : 'AIza...';
}

function setStatus(text: string, variant: 'neutral' | 'ok' | 'err' = 'neutral'): void {
  const safeText = variant === 'err' ? maskSecretText(text, [apiKeyInput.value], 260) : text;
  statusMsg.textContent = safeText;
  statusMsg.className = `status ${variant === 'neutral' ? '' : variant}`;
}

async function refreshStorageStats(): Promise<void> {
  try {
    const stats = await getExtensionStorageStats();
    const kb = stats.bytesInUse > 0 ? ` · ${Math.max(1, Math.round(stats.bytesInUse / 1024))} KB` : '';
    storageStatsEl.textContent = `${stats.savedTracks} / ${stats.maxTracks} songs${kb}`;
  } catch {
    storageStatsEl.textContent = '';
  }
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

  savedKeyPreview = formatMaskedKeyPreview(savedKey);
  apiKeyInput.value = '';
  syncApiKeyIndicators();
  targetLangSelect.value = prefs.targetLanguage;
  autoFetchToggle.checked = Boolean(prefs.autoFetchNewSongs);
  karaokeModeToggle.checked = (prefs.pronunciationStyle ?? 'standard') === 'karaoke';
  lrclibOnlyToggle.checked = Boolean(prefs.lrclibOnly);
  await refreshStorageStats();
}

saveKeyBtn.addEventListener('click', async () => {
  const key = apiKeyInput.value.trim();
  if (!key) {
    setStatus(
      savedKeyPreview
        ? `API key (${savedKeyPreview}) is already saved locally. Paste a new key to replace it.`
        : 'Enter a valid Gemini API key.',
      savedKeyPreview ? 'neutral' : 'err',
    );
    return;
  }
  await setExtensionApiKey(key);
  savedKeyPreview = formatMaskedKeyPreview(key);
  apiKeyInput.value = '';
  syncApiKeyIndicators();
  setStatus(`API key saved locally (${savedKeyPreview}).`, 'ok');
});

testKeyBtn.addEventListener('click', async () => {
  const typedKey = apiKeyInput.value.trim();
  if (!typedKey && !savedKeyPreview) {
    setStatus('Enter a Gemini API key to test.', 'err');
    return;
  }
  testKeyBtn.disabled = true;
  testKeyBtn.textContent = '...';
  setStatus(typedKey ? 'Testing Gemini API key...' : `Testing saved key (${savedKeyPreview})...`);
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'LYRICLENS_TEST_API_KEY',
      apiKey: typedKey,
    });
    if (res?.ok) {
      if (typedKey) {
        await setExtensionApiKey(typedKey);
        savedKeyPreview = formatMaskedKeyPreview(typedKey);
        apiKeyInput.value = '';
        syncApiKeyIndicators();
      }
      setStatus(
        typedKey
          ? `API key (${savedKeyPreview}) verified and saved (${res.model || 'Gemini ready'}).`
          : `Saved API key (${savedKeyPreview}) verified (${res.model || 'Gemini ready'}).`,
        'ok',
      );
    } else {
      setStatus(res?.error || 'API key test failed.', 'err');
    }
  } catch (err) {
    setStatus(err instanceof Error ? err.message : 'API key test failed.', 'err');
  } finally {
    testKeyBtn.disabled = false;
    testKeyBtn.textContent = 'Test';
  }
});

clearKeyBtn.addEventListener('click', async () => {
  await clearExtensionApiKey();
  savedKeyPreview = '';
  apiKeyInput.value = '';
  syncApiKeyIndicators();
  setStatus('Gemini API key removed from this browser.', 'ok');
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

lrclibOnlyToggle.addEventListener('change', async () => {
  await saveExtensionOverlayPrefs({ lrclibOnly: lrclibOnlyToggle.checked });
  setStatus(
    lrclibOnlyToggle.checked
      ? 'Privacy mode on: lyrics lookups use LRCLIB only.'
      : 'Multi-source lookup enabled (LRCLIB + Kugou + NetEase).',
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

exportBackupBtn.addEventListener('click', async () => {
  try {
    const payload = await exportExtensionBackup();
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = buildBackupFilename();
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus(`Exported ${payload.tracks.length} saved song(s) and settings.`, 'ok');
  } catch (err) {
    setStatus(err instanceof Error ? err.message : 'Failed to export backup.', 'err');
  }
});

importBackupBtn.addEventListener('click', () => {
  importBackupInput.value = '';
  importBackupInput.click();
});

importBackupInput.addEventListener('change', async () => {
  const file = importBackupInput.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const summary = await importExtensionBackup(text);
    const refreshedPrefs = await getExtensionOverlayPrefs();
    targetLangSelect.value = refreshedPrefs.targetLanguage;
    autoFetchToggle.checked = Boolean(refreshedPrefs.autoFetchNewSongs);
    karaokeModeToggle.checked = (refreshedPrefs.pronunciationStyle ?? 'standard') === 'karaoke';
    lrclibOnlyToggle.checked = Boolean(refreshedPrefs.lrclibOnly);
    await refreshStorageStats();
    setStatus(
      `Imported ${summary.tracksImported} song(s)${summary.prefsImported ? ' and settings' : ''}.`,
      'ok',
    );
  } catch (err) {
    setStatus(err instanceof Error ? err.message : 'Failed to import backup.', 'err');
  }
});

clearDataBtn.addEventListener('click', async () => {
  if (!clearConfirmArmed) {
    clearConfirmArmed = true;
    clearDataBtn.textContent = 'Confirm?';
    setStatus('Click "Confirm?" within 4s to wipe all saved songs & history.', 'err');
    if (clearConfirmTimer) window.clearTimeout(clearConfirmTimer);
    clearConfirmTimer = window.setTimeout(() => {
      clearConfirmArmed = false;
      clearDataBtn.textContent = 'Wipe';
      clearConfirmTimer = null;
    }, 4000);
    return;
  }

  if (clearConfirmTimer) {
    window.clearTimeout(clearConfirmTimer);
    clearConfirmTimer = null;
  }
  clearConfirmArmed = false;
  clearDataBtn.textContent = 'Wipe';
  const { removedTracks } = await clearAllExtensionLyricsData();
  await refreshStorageStats();
  setStatus(`Cleared ${removedTracks} saved song(s) and local listening history.`, 'ok');
});

void initPopup();

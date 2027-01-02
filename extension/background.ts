import type { LrcLine } from '../src/shared/types.ts';
import { maskSecretText } from '../src/shared/secretMask.ts';
import {
  annotateBatchInExtension,
  annotateSingleLineInExtension,
  fetchLrclibInExtension,
  lookupWordBreakdownInExtension,
  searchLrclibManualInExtension,
  testExtensionApiKey,
  transcribeYouTubeVideoInExtension,
} from './geminiExtensionClient.ts';
import {
  getExtensionApiKey,
  getExtensionOverlayPrefs,
  hasOptionalRegionalPermissions,
} from './storage.ts';

const OFFSCREEN_DOCUMENT_PATH = 'offscreen.html';
let activeLiveTabId: number | null = null;

async function ensureOffscreenDocument(): Promise<void> {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);
  const existingContexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [offscreenUrl],
  });

  if (existingContexts.length > 0) {
    return;
  }

  await chrome.offscreen.createDocument({
    url: OFFSCREEN_DOCUMENT_PATH,
    reasons: [chrome.offscreen.Reason.USER_MEDIA],
    justification:
      'Capture active tab audio for real-time lyric transcription while preserving speaker playback.',
  });
}

async function resolveTargetTabId(providedTabId?: number): Promise<number> {
  if (typeof providedTabId === 'number') return providedTabId;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    throw new Error('No active browser tab found.');
  }
  return tab.id;
}

async function ensureContentScriptInjected(tabId: number): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'LYRICLENS_PING' });
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js'],
    });
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Reject messages from outside this extension
  if (sender.id !== chrome.runtime.id) {
    return false;
  }

  const isExtensionContext = !sender.tab;

  const handleAsync = async () => {
    switch (message?.type) {
      case 'LYRICLENS_START_LIVE': {
        const apiKey = await getExtensionApiKey();
        if (!apiKey) {
          throw new Error('Save your Gemini API key in the LyricLens popup first.');
        }

        // Content scripts may only capture their own tab; only extension UI (popup) may specify a target tabId.
        const requestedTabId = isExtensionContext ? message.tabId : sender.tab?.id;
        const tabId = await resolveTargetTabId(requestedTabId);
        await ensureContentScriptInjected(tabId);
        await ensureOffscreenDocument();

        const streamId = await new Promise<string>((resolve, reject) => {
          chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (id) => {
            if (chrome.runtime.lastError || !id) {
              const rawMsg =
                chrome.runtime.lastError?.message || 'Unable to capture audio for this tab.';
              const friendly = /not been invoked|activeTab/i.test(rawMsg)
                ? 'Click the LyricLens toolbar icon once on this tab, then click Start Live Tab Capture.'
                : rawMsg;
              reject(new Error(friendly));
              return;
            }
            resolve(id);
          });
        });

        activeLiveTabId = tabId;
        let videoTimeMs = typeof message.videoTimeMs === 'number' ? message.videoTimeMs : 0;
        let trackTitle = typeof message.trackTitle === 'string' ? message.trackTitle : '';
        if (!trackTitle || typeof message.videoTimeMs !== 'number') {
          try {
            const info = await chrome.tabs.sendMessage(tabId, {
              type: 'LYRICLENS_GET_PLAYBACK_INFO',
            });
            if (typeof info?.videoTimeMs === 'number') videoTimeMs = info.videoTimeMs;
            if (typeof info?.trackTitle === 'string' && info.trackTitle) {
              trackTitle = info.trackTitle;
            }
          } catch {
            // Continue with defaults
          }
        }

        await chrome.runtime.sendMessage({
          type: 'LYRICLENS_OFFSCREEN_START',
          streamId,
          apiKey,
          targetLanguage: message.targetLanguage || 'English',
          tabId,
          videoTimeMs,
          trackTitle,
        });

        return { ok: true, tabId };
      }

      case 'LYRICLENS_STOP_LIVE': {
        if (!isExtensionContext && sender.tab?.id !== activeLiveTabId) {
          throw new Error('Unauthorized stop-live request.');
        }
        activeLiveTabId = null;
        try {
          await chrome.runtime.sendMessage({ type: 'LYRICLENS_OFFSCREEN_STOP' });
        } catch {
          // Offscreen may not be open
        }
        return { ok: true };
      }

      case 'LYRICLENS_LIVE_CLOCK': {
        if (sender.tab && activeLiveTabId !== null && sender.tab.id !== activeLiveTabId) {
          return { ok: false, error: 'Clock update ignored for non-active tab.' };
        }
        try {
          await chrome.runtime.sendMessage({
            type: 'LYRICLENS_OFFSCREEN_CLOCK',
            videoTimeMs: message.videoTimeMs,
            paused: message.paused,
            trackTitle: message.trackTitle,
            targetLanguage: message.targetLanguage,
          });
        } catch {
          // Offscreen may not be open
        }
        return { ok: true };
      }

      case 'LYRICLENS_LIVE_STATUS':
      case 'LYRICLENS_LIVE_INTERIM':
      case 'LYRICLENS_LIVE_FINAL':
      case 'LYRICLENS_DEBUG_LOG': {
        // Only internal extension contexts (offscreen document) may relay live stream events to tabs
        if (!isExtensionContext) {
          return { ok: false, error: 'Unauthorized relay message.' };
        }
        const targetTab = message.tabId ?? activeLiveTabId;
        if (typeof targetTab === 'number') {
          chrome.tabs.sendMessage(targetTab, message).catch(() => {});
        }
        return { ok: true };
      }

      case 'LYRICLENS_LOOKUP_LRC': {
        const [apiKey, storedPrefs, regionalGranted] = await Promise.all([
          getExtensionApiKey(),
          getExtensionOverlayPrefs(),
          hasOptionalRegionalPermissions(),
        ]);
        const result = await fetchLrclibInExtension({
          trackName: message.trackName,
          artistName: message.artistName,
          duration: message.duration,
          query: message.query,
          rawTitle: message.rawTitle,
          descriptionText: message.descriptionText,
          videoId: message.videoId,
          apiKey: apiKey || undefined,
          lrclibOnly: (storedPrefs.lrclibOnly ?? true) || !regionalGranted,
        });
        return { ok: true, ...result };
      }

      case 'LYRICLENS_TRANSCRIBE_YOUTUBE': {
        const apiKey = await getExtensionApiKey();
        if (!apiKey) {
          throw new Error('Add your Gemini API key in the LyricLens extension popup.');
        }
        const data = await transcribeYouTubeVideoInExtension({
          apiKey,
          videoId: String(message.videoId || ''),
          targetLanguage: String(message.targetLanguage || 'English'),
          trackTitle: message.trackTitle ? String(message.trackTitle) : undefined,
        });
        return { ok: true, data };
      }

      case 'LYRICLENS_SEARCH_LRC_MANUAL': {
        const [storedPrefs, regionalGranted] = await Promise.all([
          getExtensionOverlayPrefs(),
          hasOptionalRegionalPermissions(),
        ]);
        const results = await searchLrclibManualInExtension({
          query: String(message.query || ''),
          duration: typeof message.duration === 'number' ? message.duration : undefined,
          lrclibOnly: (storedPrefs.lrclibOnly ?? true) || !regionalGranted,
        });
        return { ok: true, results };
      }

      case 'LYRICLENS_ANNOTATE_BATCH': {
        const apiKey = await getExtensionApiKey();
        if (!apiKey) {
          throw new Error('Add your Gemini API key in the LyricLens extension popup.');
        }
        const annotated = await annotateBatchInExtension({
          apiKey,
          lines: message.lines as LrcLine[],
          targetLanguage: message.targetLanguage || 'English',
          trackTitle: message.trackTitle,
          artist: message.artist,
        });
        return { ok: true, data: annotated };
      }

      case 'LYRICLENS_LOOKUP_WORD': {
        const apiKey = await getExtensionApiKey();
        if (!apiKey) {
          throw new Error('Add your Gemini API key in the LyricLens extension popup.');
        }
        const breakdown = await lookupWordBreakdownInExtension({
          apiKey,
          word: String(message.word || ''),
          line: String(message.line || ''),
          targetLanguage: String(message.targetLanguage || 'English'),
          trackTitle: message.trackTitle ? String(message.trackTitle) : undefined,
        });
        return { ok: true, data: breakdown };
      }

      case 'LYRICLENS_ANNOTATE_LINE': {
        const apiKey = await getExtensionApiKey();
        if (!apiKey) {
          throw new Error('Add your Gemini API key in the LyricLens extension popup.');
        }
        const annotated = await annotateSingleLineInExtension({
          apiKey,
          line: String(message.line || ''),
          previousLines: Array.isArray(message.previousLines)
            ? (message.previousLines as string[])
            : [],
          targetLanguage: String(message.targetLanguage || 'English'),
        });
        return { ok: true, data: annotated };
      }

      case 'LYRICLENS_INJECT_AND_TOGGLE': {
        if (!isExtensionContext) {
          throw new Error('Unauthorized overlay toggle request.');
        }
        const tabId = await resolveTargetTabId(message.tabId);
        await ensureContentScriptInjected(tabId);
        await chrome.tabs.sendMessage(tabId, {
          type: 'LYRICLENS_TOGGLE_OVERLAY',
          visible: message.visible,
        });
        return { ok: true };
      }

      case 'LYRICLENS_TRIGGER_LRC_SEARCH': {
        if (!isExtensionContext) {
          throw new Error('Unauthorized LRC trigger request.');
        }
        const tabId = await resolveTargetTabId(message.tabId);
        await ensureContentScriptInjected(tabId);
        await chrome.tabs.sendMessage(tabId, message);
        return { ok: true };
      }

      case 'LYRICLENS_TEST_API_KEY': {
        if (!isExtensionContext) {
          throw new Error('Unauthorized API key test request.');
        }
        const keyToTest =
          typeof message.apiKey === 'string' && message.apiKey.trim()
            ? message.apiKey.trim()
            : await getExtensionApiKey();
        if (!keyToTest) {
          throw new Error('Enter a Gemini API key first.');
        }
        const verified = await testExtensionApiKey(keyToTest);
        return { ok: true, model: verified.model };
      }

      default:
        return { ok: false, error: 'Unknown message type' };
    }
  };

  handleAsync()
    .then((res) => sendResponse(res))
    .catch((err) => {
      const rawError = err instanceof Error ? err.message : String(err);
      const messageKey = typeof message?.apiKey === 'string' ? message.apiKey : '';
      void getExtensionApiKey()
        .catch(() => '')
        .then((storedKey) => {
          sendResponse({
            ok: false,
            error: maskSecretText(rawError, [storedKey, messageKey], 320),
          });
        });
    });

  return true;
});

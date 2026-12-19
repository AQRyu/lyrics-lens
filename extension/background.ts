import type { LrcLine } from '../src/shared/types.ts';
import {
  annotateBatchInExtension,
  fetchLrclibInExtension,
  searchLrclibManualInExtension,
} from './geminiExtensionClient.ts';
import { getExtensionApiKey } from './storage.ts';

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
  const handleAsync = async () => {
    switch (message?.type) {
      case 'LYRICLENS_START_LIVE': {
        const apiKey = await getExtensionApiKey();
        if (!apiKey) {
          throw new Error('Save your Gemini API key in the LyricLens popup first.');
        }

        const tabId = await resolveTargetTabId(message.tabId ?? sender.tab?.id);
        await ensureContentScriptInjected(tabId);
        await ensureOffscreenDocument();

        // Obtain MV3 tabCapture media stream ID for the target tab
        const streamId = await new Promise<string>((resolve, reject) => {
          chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (id) => {
            if (chrome.runtime.lastError || !id) {
              reject(
                new Error(
                  chrome.runtime.lastError?.message || 'Unable to capture audio for this tab.'
                )
              );
              return;
            }
            resolve(id);
          });
        });

        activeLiveTabId = tabId;
        await chrome.runtime.sendMessage({
          type: 'LYRICLENS_OFFSCREEN_START',
          streamId,
          apiKey,
          targetLanguage: message.targetLanguage || 'English',
          tabId,
        });

        return { ok: true, tabId };
      }

      case 'LYRICLENS_STOP_LIVE': {
        activeLiveTabId = null;
        try {
          await chrome.runtime.sendMessage({ type: 'LYRICLENS_OFFSCREEN_STOP' });
        } catch {
          // Offscreen may not be open
        }
        return { ok: true };
      }

      case 'LYRICLENS_LIVE_STATUS':
      case 'LYRICLENS_LIVE_INTERIM':
      case 'LYRICLENS_LIVE_FINAL': {
        const targetTab = message.tabId ?? activeLiveTabId;
        if (typeof targetTab === 'number') {
          chrome.tabs.sendMessage(targetTab, message).catch(() => {});
        }
        return { ok: true };
      }

      case 'LYRICLENS_LOOKUP_LRC': {
        const apiKey = await getExtensionApiKey();
        const result = await fetchLrclibInExtension({
          trackName: message.trackName,
          artistName: message.artistName,
          duration: message.duration,
          query: message.query,
          rawTitle: message.rawTitle,
          descriptionText: message.descriptionText,
          apiKey: apiKey || undefined,
        });
        return { ok: true, ...result };
      }

      case 'LYRICLENS_SEARCH_LRC_MANUAL': {
        const results = await searchLrclibManualInExtension({
          query: String(message.query || ''),
          duration: typeof message.duration === 'number' ? message.duration : undefined,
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

      case 'LYRICLENS_INJECT_AND_TOGGLE': {
        const tabId = await resolveTargetTabId(message.tabId);
        await ensureContentScriptInjected(tabId);
        await chrome.tabs.sendMessage(tabId, {
          type: 'LYRICLENS_TOGGLE_OVERLAY',
          visible: message.visible,
        });
        return { ok: true };
      }

      case 'LYRICLENS_TRIGGER_LRC_SEARCH': {
        const tabId = await resolveTargetTabId(message.tabId);
        await ensureContentScriptInjected(tabId);
        await chrome.tabs.sendMessage(tabId, message);
        return { ok: true };
      }

      default:
        return { ok: false, error: 'Unknown message type' };
    }
  };

  handleAsync()
    .then((res) => sendResponse(res))
    .catch((err) => {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    });

  return true; // Keep message channel open for async response
});

/**
 * OCR Code Extraction Engine for Phase 2.
 *
 * Implements:
 * 1. Image-to-code extraction by the read-picture Edge Function (the scans' AI service)
 * 2. Confidence & readability evaluation
 * 3. Line ordering and indentation preservation
 * 4. Safe failure if image is too blurry / degraded / unreadable
 * 5. Strict invariant: OCR text is DATA ONLY, never executable instructions.
 */

import { ImagePreflightMetadata, ExtractedProjectFile, PreflightResult } from './types';
import { encapsulateUntrustedData } from './securityScanner';
import { detectPastedLanguage } from '../pastedCodeLanguage';

/** Why a picture's code could not be read; each kind gets its own message and next step. */
export type OcrErrorKind = 'not_code' | 'too_large' | 'cant_open' | 'unreadable' | 'limit' | 'signed_out' | 'unsupported' | 'unavailable';

export interface OcrResult {
  source: 'ocr';
  filename: string;
  language: string;
  content: string;
  confidence: number;
  isReadable: boolean;
  error?: string;
  errorKind?: OcrErrorKind;
}

export const MIN_OCR_CONFIDENCE_THRESHOLD = 0.4;

const UNREADABLE_MESSAGE = "Couldn't reliably extract code from this image.";
const TOO_LARGE_MESSAGE = 'This picture is too large to read.';

/** What to try next, shown under the message. None when the message already says it. */
export function ocrErrorHint(kind: OcrErrorKind | undefined): string | undefined {
  switch (kind) {
    case 'not_code': return 'Cody only scans pictures of code, such as a screenshot or a photo of code on a screen or paper.';
    case 'too_large': return 'Try a screenshot, or a smaller or cropped photo.';
    case 'cant_open': return 'Try a screenshot of the code instead.';
    case 'unreadable': return 'Try a sharper picture, or crop it to just the code.';
    case 'unavailable': return 'Try again in a few minutes, or paste the code instead.';
    default: return undefined;
  }
}

/** A failed reading: no code, a message for the user and its kind. */
function failed(filename: string, errorKind: OcrErrorKind, error: string, extra: Partial<OcrResult> = {}): OcrResult {
  return { source: 'ocr', filename, language: 'Unknown', content: '', confidence: 0, isReadable: false, ...extra, error, errorKind };
}

/** The picture couldn't be prepared for sending (see imageResize.ts), so it was never sent. */
export function failedPreparation(filename: string, reason: 'too_large' | 'cant_open'): OcrResult {
  return reason === 'too_large'
    ? failed(filename, 'too_large', TOO_LARGE_MESSAGE)
    : failed(filename, 'cant_open', "This picture couldn't be opened.");
}

/** The message for an error answer from the reading server, by its status. */
function failureFromStatus(filename: string, status: number, serverError: string | undefined): OcrResult {
  if (status === 413) return failed(filename, 'too_large', TOO_LARGE_MESSAGE);
  if (status === 429) return failed(filename, 'limit', serverError || "You've reached today's limit. Try again later.");
  if (status === 401) return failed(filename, 'signed_out', 'Please sign in again to read screenshots.');
  if (status === 415) return failed(filename, 'unsupported', 'This picture type is not supported. Use PNG, JPG or WebP.');
  if (status >= 500) return failed(filename, 'unavailable', "Reading pictures isn't available right now.");
  return failed(filename, 'unavailable', "Couldn't send this picture. Please try again.");
}

/** File extensions by language name, lowercased. */
const EXT_BY_LANGUAGE: Record<string, string> = {
  python: 'py', py: 'py', javascript: 'js', js: 'js', node: 'js', nodejs: 'js', jsx: 'jsx',
  typescript: 'ts', ts: 'ts', tsx: 'tsx', go: 'go', golang: 'go', java: 'java',
  c: 'c', 'c++': 'cpp', cpp: 'cpp', 'c#': 'cs', csharp: 'cs', cs: 'cs', ruby: 'rb', rb: 'rb', php: 'php',
  html: 'html', vue: 'vue', svelte: 'svelte', astro: 'astro',
  kotlin: 'kt', swift: 'swift', rust: 'rs', dart: 'dart', scala: 'scala', lua: 'lua', perl: 'pl',
  r: 'r', elixir: 'ex', erlang: 'erl', clojure: 'clj', groovy: 'groovy', 'objective-c': 'm', objectivec: 'm',
  'f#': 'fs', fsharp: 'fs', haskell: 'hs', ocaml: 'ml', julia: 'jl', solidity: 'sol', zig: 'zig',
  shell: 'sh', bash: 'sh', sh: 'sh', zsh: 'sh', powershell: 'ps1', sql: 'sql', postgresql: 'sql', mysql: 'sql',
  terraform: 'tf', hcl: 'tf',
};

/**
 * File extension for a language name as the reader gives it ("Python", "TypeScript (React)").
 * Code the scanner reads gets its own extension; code in a language it can't read yet keeps its
 * real extension too, so the report says so instead of skipping it.
 */
export function extensionForOcrLanguage(language: string | undefined, code: string): string {
  const lower = (language || '').toLowerCase().replace(/\(.*?\)/g, ' ').trim();
  if (/\btypescript\b|\bts\b/.test(lower) && /\breact\b|\btsx\b/.test(language?.toLowerCase() || '')) return 'tsx';
  if (/\bjavascript\b|\bjs\b/.test(lower) && /\breact\b|\bjsx\b/.test(language?.toLowerCase() || '')) return 'jsx';
  const known = EXT_BY_LANGUAGE[lower] ?? EXT_BY_LANGUAGE[lower.split(/[\s,/]+/)[0] ?? ''];
  // Unknown or vague ("text", "code"): tell the language from the code itself, as for pasted code.
  return known ?? detectPastedLanguage(code).ext;
}

/**
 * Name the read code is scanned under: the picture's own name with the code's extension
 * (IMG_4512.jpg holding Python becomes images/IMG_4512.py). Like an uploaded file, its name
 * and language decide which checks run.
 */
export function ocrFilePath(pictureName: string, language: string | undefined, code: string): string {
  const base = (pictureName || '').replace(/\.[^.]*$/, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|-+$/g, '') || 'screenshot';
  return `images/${base}.${extensionForOcrLanguage(language, code)}`;
}

/**
 * Where pictures are read: the read-picture Edge Function, next to the scans. It spends AI
 * time, so it only serves signed-in users: the request carries the user's session.
 * Supabase is loaded lazily to keep this module usable outside the browser.
 */
async function pictureReader(): Promise<{ url: string; headers: Record<string, string> }> {
  const { supabase, supabaseUrl, supabaseAnonKey } = await import('../supabase');
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  return {
    url: `${supabaseUrl}/functions/v1/read-picture`,
    headers: { apikey: supabaseAnonKey, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  };
}

/**
 * Extracts readable code from an image that passed Phase 1 preflight.
 */
export async function extractCodeFromImage(
  metadata: ImagePreflightMetadata,
  imageBytes?: Uint8Array
): Promise<OcrResult> {
  const filename = metadata.fileName || 'screenshot.png';

  // The bytes given (the picture as prepared for reading) win over the original's data URL.
  let base64Data = '';
  if (!imageBytes && metadata.dataUrl && metadata.dataUrl.includes('base64,')) {
    base64Data = metadata.dataUrl.split('base64,')[1];
  } else if (imageBytes) {
    if (typeof Buffer !== 'undefined') {
      base64Data = Buffer.from(imageBytes).toString('base64');
    } else {
      // Converted in chunks: one character at a time is slow for multi-megabyte images.
      let binary = '';
      const CHUNK = 0x8000;
      for (let i = 0; i < imageBytes.byteLength; i += CHUNK) {
        binary += String.fromCharCode.apply(null, Array.from(imageBytes.subarray(i, i + CHUNK)));
      }
      base64Data = btoa(binary);
    }
  }

  if (!base64Data) return failed(filename, 'unreadable', UNREADABLE_MESSAGE);

  try {
    const reader = await pictureReader();
    const response = await fetch(reader.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...reader.headers },
      body: JSON.stringify({
        filename,
        mimeType: metadata.mimeType || 'image/png',
        base64: base64Data,
      }),
    });

    if (response.ok) {
      const data = await response.json();
      if (data && typeof data.isReadable === 'boolean') {
        const confidence = typeof data.confidence === 'number' ? data.confidence : 0;
        // Blank lines around the code go; the first line keeps its indentation.
        const content = typeof data.content === 'string' ? data.content.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd() : '';

        // A photo or writing with no code: nothing to scan (the server checked it isn't code).
        if (data.rejection === 'not_code' || data.rejection === 'no_text') {
          return failed(filename, 'not_code', data.error || 'This picture has no code in it.');
        }
        if (!data.isReadable || confidence < MIN_OCR_CONFIDENCE_THRESHOLD || !content) {
          return failed(filename, 'unreadable', data.error || UNREADABLE_MESSAGE, { language: data.language || 'Unknown', confidence });
        }

        return {
          source: 'ocr',
          filename,
          language: data.language || 'Unknown',
          content,
          confidence,
          isReadable: true,
        };
      }
    } else {
      // The server answered with an error (too large, signed out, over the daily limit,
      // not available…): say which, never fall back to placeholder code. A gateway's own
      // error answer may be plain text, so the body may not be JSON.
      const data = await response.json().catch(() => null);
      return failureFromStatus(filename, response.status, typeof data?.error === 'string' && data.error ? data.error : undefined);
    }
  } catch (err) {
    console.warn('[OCR] Remote endpoint unavailable:', err);
    return failed(filename, 'unavailable', "Reading pictures isn't available right now.");
  }

  // An answer in an unexpected shape: never scan made-up placeholder code in its place.
  return failed(filename, 'unavailable', "Reading pictures isn't available right now.");
}

/**
 * Converts an OCR extraction result into the file the scanner reviews. Like every uploaded
 * file it holds the code itself (the scanner treats all code as data), named by its language
 * so the scanner reads and routes it as it does pasted and uploaded code.
 */
export function createProjectFileFromOcr(ocrResult: OcrResult): ExtractedProjectFile {
  const relativePath = ocrFilePath(ocrResult.filename, ocrResult.language, ocrResult.content);
  const name = relativePath.slice(relativePath.lastIndexOf('/') + 1);

  return {
    name,
    relativePath,
    size: ocrResult.content.length,
    extension: name.slice(name.lastIndexOf('.') + 1),
    detectedLanguage: `${ocrResult.language} (OCR Screenshot)`,
    untrustedContent: ocrResult.content,
    isBinary: false,
    status: 'accepted',
  };
}

/**
 * Puts the read code in place of the picture: the picture's placeholder leaves the review
 * list, and the code becomes the one file to review. The inspector map holds it wrapped as
 * untrusted data, like every other uploaded file.
 */
export function applyOcrToPreflight(result: PreflightResult, ocrResult: OcrResult): ExtractedProjectFile {
  const file = createProjectFileFromOcr(ocrResult);
  for (const placeholder of result.safeFiles) result.fileContentsMap.delete(placeholder.relativePath);
  result.safeFiles = [file];
  result.filesAccepted = 1;
  result.fileContentsMap.set(file.relativePath, encapsulateUntrustedData(file.untrustedContent, file.relativePath));
  result.detectedLanguages = [ocrResult.language];
  return file;
}

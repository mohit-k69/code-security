/**
 * What the upload screen tells the person: only whether Cody can review the upload and, if not,
 * a plain reason and what to do. How the upload was checked stays out of sight: no list of checks,
 * no counts, and none of the checks' own wording (which names what Cody looks for).
 */
import { PreflightResult } from './types';
import { UPLOAD_LIMITS } from './fileSignature';

export interface UploadRefusal {
  title: string;
  message: string;
  /** What to do next. */
  hint?: string;
}

/** For anything that can't be opened safely: says no more than that. */
export const CANT_REVIEW: UploadRefusal = {
  title: "Can't Review This Upload",
  message: "Cody can't open this upload safely, so it wasn't reviewed.",
  hint: 'Upload your code files, or a fresh ZIP of your project folder.',
};

/** Nothing in the upload that Cody reviews. */
export const NO_CODE: UploadRefusal = {
  title: 'No Code to Review',
  message: 'This upload has no code or config files Cody can review.',
  hint: 'Upload source files such as .js, .py or .ts, or a ZIP of your project.',
};

const MB = 1024 * 1024;

/** Each internal refusal message, matched by its wording, to what the person is told. */
const REFUSALS: Array<[RegExp, UploadRefusal]> = [
  [/files at once/i, {
    title: 'Too Many Files',
    message: `You can upload up to ${UPLOAD_LIMITS.MAX_UPLOAD_FILES_AT_ONCE} files at once.`,
    hint: 'To check more, upload a ZIP of your project.',
  }],
  [/only one ZIP/i, {
    title: 'One ZIP at a Time',
    message: 'Please upload one ZIP at a time.',
  }],
  [/^ZIP archive size/i, {
    title: 'ZIP Too Large',
    message: `This ZIP is larger than ${UPLOAD_LIMITS.MAX_ZIP_SIZE_BYTES / MB} MB.`,
    hint: 'Upload a smaller part of the project, or only its code files.',
  }],
  [/^ZIP archive contains \d+ items/i, {
    title: 'Too Many Files',
    message: `This ZIP has more than ${UPLOAD_LIMITS.MAX_FILE_COUNT} files.`,
    hint: 'Leave out folders such as node_modules, or upload a smaller part of the project.',
  }],
  [/more than \d+ reviewable files/i, {
    title: 'Too Many Files',
    message: `Cody reviews up to ${UPLOAD_LIMITS.MAX_REVIEWABLE_FILES} code files at a time.`,
    hint: 'Upload a smaller part of the project.',
  }],
  [/extracted-content limit/i, {
    title: 'Project Too Large',
    message: 'This project is too large to check in one upload.',
    hint: 'Upload a smaller part of it.',
  }],
  [/^Image size/i, {
    title: 'Picture Too Large',
    message: `This picture is larger than ${UPLOAD_LIMITS.MAX_IMAGE_SIZE_BYTES / MB} MB.`,
    hint: 'Try a screenshot, or a smaller or cropped photo.',
  }],
  [/^Image dimensions/i, {
    title: 'Picture Too Large',
    message: 'This picture is too large to open.',
    hint: 'Try a screenshot, or a smaller or cropped photo.',
  }],
  [/not a valid image|too small or corrupted|Malformed, corrupted, or unsupported image|Invalid or malformed image/i, {
    title: "Can't Open This Picture",
    message: "This picture couldn't be opened.",
    hint: 'Use a PNG, JPEG or WebP picture, such as a screenshot.',
  }],
  [/^Corrupted or invalid ZIP|^Failed ZIP inspection/i, {
    title: "Can't Open This ZIP",
    message: "This ZIP couldn't be opened. It may be damaged.",
    hint: 'Zip your project folder again and upload it.',
  }],
  [/^Filename rejected/i, {
    title: 'File Name Not Allowed',
    message: "This file's name can't be used.",
    hint: 'Rename the file and try again.',
  }],
  [/no supported source code|No reviewable source code/i, NO_CODE],
  [/^No files were provided/i, {
    title: 'No File Received',
    message: 'No file was received.',
    hint: 'Choose a file to upload.',
  }],
  [/executable|installer/i, {
    title: "Can't Review This Upload",
    message: "Cody doesn't open programs or installers.",
    hint: 'Upload your code files, or a ZIP of them, instead.',
  }],
];

/** Why an upload was refused, in plain words. Never repeats the internal message. */
export function describeRefusal(result: PreflightResult): UploadRefusal {
  const internal = result.errorMessage || result.threatGate?.blockReason || '';
  // Refused for how the files were given (one picture at a time): that message is already plain.
  if (result.refusedForUploadRule && internal) {
    return { title: 'One Picture at a Time', message: internal };
  }
  for (const [pattern, refusal] of REFUSALS) {
    if (pattern.test(internal)) return refusal;
  }
  // Anything else (an unsafe archive, an unknown reason): no detail.
  return CANT_REVIEW;
}

/** Files in the upload that won't be reviewed, said plainly (never which check left them out). */
export function leftOutNote(result: PreflightResult): string | undefined {
  const n = result.uploadType === 'image' ? 0 : result.filesRejected || 0;
  if (n <= 0) return undefined;
  return `${n} ${n === 1 ? 'file' : 'files'} left out: too large or not code`;
}

export interface PictureReadState {
  isRunning: boolean;
  isComplete: boolean;
  error?: string;
  hint?: string;
  noCode?: boolean;
}

export type UploadOutcome =
  | { kind: 'checking'; title: string }
  | { kind: 'refused'; refusal: UploadRefusal }
  | { kind: 'ready' };

/** Where the upload stands, as the screen shows it. */
export function uploadOutcome(
  isProcessing: boolean,
  result: PreflightResult | null,
  picture?: PictureReadState
): UploadOutcome {
  if (picture?.isRunning) return { kind: 'checking', title: 'Reading the code in your picture…' };
  if (isProcessing || !result) return { kind: 'checking', title: 'Checking your upload…' };

  const blocked = result.overallStatus === 'rejected' || result.threatGateDecision === 'BLOCK';
  if (blocked) return { kind: 'refused', refusal: describeRefusal(result) };

  if (result.uploadType === 'image') {
    if (picture?.error) {
      return {
        kind: 'refused',
        refusal: {
          title: picture.noCode ? 'No Code Found' : "Couldn't Read the Code",
          message: picture.error,
          hint: picture.hint,
        },
      };
    }
    if (!picture?.isComplete) return { kind: 'refused', refusal: { title: "Couldn't Read the Code", message: "Couldn't reliably extract code from this image." } };
  }

  if (!result.safeFiles || result.safeFiles.length === 0) return { kind: 'refused', refusal: NO_CODE };
  return { kind: 'ready' };
}

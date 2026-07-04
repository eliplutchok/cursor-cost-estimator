import { getEncoding, type Tiktoken } from "js-tiktoken";
import { logger } from "../logger";

/**
 * Counts output tokens. Cursor already reports INPUT tokens via its context
 * tree, so this is only used to size the model's generated text.
 *
 * We use OpenAI's o200k_base encoding as a single approximation across
 * providers. It is exact for GPT/Composer and a close proxy for Claude/Gemini;
 * residual error is folded into later calibration. Loading is lazy because the
 * BPE ranks are a few hundred KB.
 */
let encoding: Tiktoken | undefined;

// Above this many characters we skip the BPE pass (which is synchronous and
// would jank the extension host) and use a cheap chars-per-token estimate.
const MAX_EXACT_TOKENIZE_CHARS = 400_000;
const APPROX_CHARS_PER_TOKEN = 4;

export function countTokens(text: string): number {
  if (!text) {
    return 0;
  }
  if (text.length > MAX_EXACT_TOKENIZE_CHARS) {
    return Math.ceil(text.length / APPROX_CHARS_PER_TOKEN);
  }
  try {
    encoding ??= getEncoding("o200k_base");
    return encoding.encode(text).length;
  } catch (err) {
    logger.error("Tokenizer failed; falling back to char/4 estimate.", err);
    return Math.ceil(text.length / APPROX_CHARS_PER_TOKEN);
  }
}

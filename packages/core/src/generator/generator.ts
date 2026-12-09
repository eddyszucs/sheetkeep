export interface GeneratorOptions {
  length: number; // 8..64
  lowercase: boolean;
  uppercase: boolean;
  digits: boolean;
  symbols: boolean;
  excludeAmbiguous: boolean;
}

export interface GeneratedPassword {
  value: string;
  entropyBits: number;
}

export const LOWERCASE_CHARS = 'abcdefghijklmnopqrstuvwxyz';
export const UPPERCASE_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const DIGIT_CHARS = '0123456789';
export const SYMBOL_CHARS = '!@#$%^&*()-_=+[]{};:,.?/';
export const AMBIGUOUS_CHARS = '0Oo1lI|';

export const DEFAULT_GENERATOR_OPTIONS: GeneratorOptions = {
  length: 20,
  lowercase: true,
  uppercase: true,
  digits: true,
  symbols: true,
  excludeAmbiguous: false,
};

export const MIN_GENERATOR_LENGTH = 8;
export const MAX_GENERATOR_LENGTH = 64;

function filterAmbiguous(chars: string, excludeAmbiguous: boolean): string {
  if (!excludeAmbiguous) return chars;
  return Array.from(chars)
    .filter((char) => !AMBIGUOUS_CHARS.includes(char))
    .join('');
}

/** Uniform integer in [0, maxExclusive) using rejection sampling. */
function randomInt(maxExclusive: number): number {
  if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) {
    throw new Error('Random range must be a positive integer.');
  }
  const range = 0x1_0000_0000;
  const limit = Math.floor(range / maxExclusive) * maxExclusive;
  const buffer = new Uint32Array(1);
  for (;;) {
    globalThis.crypto.getRandomValues(buffer);
    const value = buffer[0]!;
    if (value < limit) return value % maxExclusive;
  }
}

function randomChar(alphabet: string): string {
  return alphabet[randomInt(alphabet.length)]!;
}

export function validateGeneratorOptions(options: GeneratorOptions): string | null {
  if (!Number.isInteger(options.length)) return 'Length must be a whole number.';
  if (options.length < MIN_GENERATOR_LENGTH || options.length > MAX_GENERATOR_LENGTH) {
    return `Length must be between ${MIN_GENERATOR_LENGTH} and ${MAX_GENERATOR_LENGTH}.`;
  }
  if (!options.lowercase && !options.uppercase && !options.digits && !options.symbols) {
    return 'Select at least one character class.';
  }
  return null;
}

export function alphabetFor(options: GeneratorOptions): string {
  return [
    options.lowercase ? filterAmbiguous(LOWERCASE_CHARS, options.excludeAmbiguous) : '',
    options.uppercase ? filterAmbiguous(UPPERCASE_CHARS, options.excludeAmbiguous) : '',
    options.digits ? filterAmbiguous(DIGIT_CHARS, options.excludeAmbiguous) : '',
    options.symbols ? filterAmbiguous(SYMBOL_CHARS, options.excludeAmbiguous) : '',
  ].join('');
}

export function entropyBits(length: number, alphabetSize: number): number {
  if (alphabetSize <= 1 || length <= 0) return 0;
  return Math.round(length * Math.log2(alphabetSize) * 10) / 10;
}

export function strengthLabel(bits: number): string {
  if (bits < 40) return 'Weak';
  if (bits < 60) return 'Fair';
  if (bits < 80) return 'Strong';
  return 'Very strong';
}

export function generatePassword(options: GeneratorOptions): GeneratedPassword {
  const error = validateGeneratorOptions(options);
  if (error) throw new Error(error);

  const classes: string[] = [];
  if (options.lowercase) {
    classes.push(filterAmbiguous(LOWERCASE_CHARS, options.excludeAmbiguous));
  }
  if (options.uppercase) {
    classes.push(filterAmbiguous(UPPERCASE_CHARS, options.excludeAmbiguous));
  }
  if (options.digits) {
    classes.push(filterAmbiguous(DIGIT_CHARS, options.excludeAmbiguous));
  }
  if (options.symbols) {
    classes.push(filterAmbiguous(SYMBOL_CHARS, options.excludeAmbiguous));
  }

  const alphabet = classes.join('');
  const characters: string[] = classes.map((chars) => randomChar(chars));

  while (characters.length < options.length) {
    characters.push(randomChar(alphabet));
  }

  // Fisher-Yates with rejection-sampled indices, so the guaranteed characters
  // are not stuck at the front and there is no modulo bias.
  for (let i = characters.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    const temporary = characters[i]!;
    characters[i] = characters[j]!;
    characters[j] = temporary;
  }

  return {
    value: characters.join(''),
    entropyBits: entropyBits(options.length, alphabet.length),
  };
}

export interface PassphraseStrength {
  bits: number;
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
  acceptable: boolean;
}

export function estimatePassphraseStrength(passphrase: string): PassphraseStrength {
  if (passphrase.length === 0) {
    return { bits: 0, score: 0, label: 'Empty', acceptable: false };
  }

  let pool = 0;
  if (/[a-z]/.test(passphrase)) pool += 26;
  if (/[A-Z]/.test(passphrase)) pool += 26;
  if (/[0-9]/.test(passphrase)) pool += 10;
  if (/[^A-Za-z0-9]/.test(passphrase)) pool += 32;
  if (/[^\x20-\x7e]/.test(passphrase)) pool += 100;

  let bits = passphrase.length * Math.log2(Math.max(2, pool));
  const uniqueRatio = new Set(Array.from(passphrase)).size / Math.max(1, passphrase.length);
  bits *= 0.65 + 0.35 * uniqueRatio;

  const rounded = Math.round(bits);
  const score: PassphraseStrength['score'] =
    rounded < 40 ? 0 : rounded < 60 ? 1 : rounded < 80 ? 2 : rounded < 100 ? 3 : 4;

  return {
    bits: rounded,
    score,
    label: strengthLabel(rounded),
    acceptable: passphrase.length >= 12,
  };
}

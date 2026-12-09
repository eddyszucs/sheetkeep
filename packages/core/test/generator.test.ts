import { describe, expect, it } from 'vitest';
import {
  AMBIGUOUS_CHARS,
  DEFAULT_GENERATOR_OPTIONS,
  DIGIT_CHARS,
  LOWERCASE_CHARS,
  SYMBOL_CHARS,
  UPPERCASE_CHARS,
  alphabetFor,
  estimatePassphraseStrength,
  generatePassword,
  strengthLabel,
  validateGeneratorOptions,
  type GeneratorOptions,
} from '../src/generator/generator.js';

function containsAny(value: string, alphabet: string): boolean {
  return Array.from(value).some((char) => alphabet.includes(char));
}

describe('generatePassword', () => {
  it('honours the exact length', () => {
    for (const length of [8, 12, 20, 44, 64]) {
      const result = generatePassword({ ...DEFAULT_GENERATOR_OPTIONS, length });
      expect(result.value).toHaveLength(length);
      expect(result.entropyBits).toBeGreaterThan(0);
    }
  });

  it('includes every selected class in 500 samples', () => {
    for (let i = 0; i < 500; i += 1) {
      const value = generatePassword({ ...DEFAULT_GENERATOR_OPTIONS, length: 8 }).value;
      expect(containsAny(value, LOWERCASE_CHARS)).toBe(true);
      expect(containsAny(value, UPPERCASE_CHARS)).toBe(true);
      expect(containsAny(value, DIGIT_CHARS)).toBe(true);
      expect(containsAny(value, SYMBOL_CHARS)).toBe(true);
    }
  });

  it('uses only characters from the selected alphabet', () => {
    const options: GeneratorOptions = {
      length: 40,
      lowercase: false,
      uppercase: true,
      digits: false,
      symbols: true,
      excludeAmbiguous: false,
    };
    const alphabet = alphabetFor(options);
    for (let i = 0; i < 100; i += 1) {
      const value = generatePassword(options).value;
      for (const char of value) {
        expect(alphabet).toContain(char);
      }
    }
  });

  it('excludes ambiguous characters when asked', () => {
    const options: GeneratorOptions = {
      ...DEFAULT_GENERATOR_OPTIONS,
      length: 64,
      excludeAmbiguous: true,
    };
    for (let i = 0; i < 100; i += 1) {
      const value = generatePassword(options).value;
      for (const char of AMBIGUOUS_CHARS) {
        expect(value).not.toContain(char);
      }
    }
  });

  it('rejects invalid options', () => {
    expect(() => generatePassword({ ...DEFAULT_GENERATOR_OPTIONS, length: 7 })).toThrow();
    expect(() => generatePassword({ ...DEFAULT_GENERATOR_OPTIONS, length: 65 })).toThrow();
    expect(() =>
      generatePassword({
        ...DEFAULT_GENERATOR_OPTIONS,
        lowercase: false,
        uppercase: false,
        digits: false,
        symbols: false,
      }),
    ).toThrow();
    expect(
      validateGeneratorOptions({ ...DEFAULT_GENERATOR_OPTIONS, length: 8.5 }),
    ).not.toBeNull();
  });

  it('computes an entropy estimate from length and alphabet', () => {
    const result = generatePassword({ ...DEFAULT_GENERATOR_OPTIONS, length: 20 });
    expect(result.entropyBits).toBeGreaterThan(100);
    expect(strengthLabel(30)).toBe('Weak');
    expect(strengthLabel(70)).toBe('Strong');
    expect(strengthLabel(100)).toBe('Very strong');
  });

  it('spreads the guaranteed characters (smoke test, no obvious positional bias)', () => {
    const counts = [0, 0, 0, 0, 0, 0, 0, 0];
    const options: GeneratorOptions = { ...DEFAULT_GENERATOR_OPTIONS, length: 8 };
    for (let i = 0; i < 400; i += 1) {
      const value = generatePassword(options).value;
      const index = Array.from(value).findIndex((char) => SYMBOL_CHARS.includes(char));
      if (index >= 0) counts[index] += 1;
    }
    expect(counts[0]).toBeLessThan(120);
    expect(counts[7]).toBeLessThan(120);
  });
});

describe('estimatePassphraseStrength', () => {
  it('marks short passphrases unacceptable', () => {
    expect(estimatePassphraseStrength('short').acceptable).toBe(false);
  });

  it('rates a long mixed passphrase higher than a short lowercase one', () => {
    const weak = estimatePassphraseStrength('passwordpassword');
    const strong = estimatePassphraseStrength('Correct-Horse-Battery-9!');
    expect(strong.bits).toBeGreaterThan(weak.bits);
    expect(strong.acceptable).toBe(true);
    expect(strong.score).toBeGreaterThanOrEqual(3);
  });
});

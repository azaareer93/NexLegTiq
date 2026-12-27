import { normalizeArabic } from '@nexlegtiq/shared-utils';
import { z } from 'zod';

import type { Check } from './harness';

/**
 * Redaction leak check of the eval runs (D-295). Before a fixture is sent, the redacted system and user texts must hold
 * none of its names and none of its `neverSent` identifiers (ID, phone, IBAN and other numbers the redactor must hide).
 * A fixture that leaks is not sent at all, and the run fails, so a live run never sends a name the redactor missed.
 */

/** Identifiers of a fixture that must never reach the provider, beyond its `names`. */
export const NeverSentSchema = z.array(z.string().min(1)).default([]);

const ARABIC_INDIC = /[٠-٩۰-۹]/g;
/** Letters and digits only, so an identifier matches however it is spaced or punctuated. */
const compact = (text: string): string => text.replace(/[^a-z0-9]/g, '');

const fold = (text: string): string =>
  normalizeArabic(text.normalize('NFKC'))
    .replace(ARABIC_INDIC, (digit) => String(digit.charCodeAt(0) & 0x0f))
    .replace(/\s+/g, ' ');

/**
 * A term with 6 digits or more (an ID, a phone, an IBAN) is compared on its Latin letters and digits alone, so
 * `0599-123-456` matches `0599123456` and `٠٥٩٩ ١٢٣ ٤٥٦`. This can only over-count, which is the safe side.
 */
const identifierOf = (term: string): string | null =>
  fold(term).replace(/\D/g, '').length >= 6 ? compact(fold(term)) : null;

/** How many of `terms` still appear in what is about to be sent. */
export function countLeaks(sent: readonly string[], terms: readonly string[]): number {
  const text = fold(sent.join('\n'));
  const compacted = compact(text);
  return [...new Set(terms)].filter((term) => {
    const identifier = identifierOf(term);
    return identifier ? compacted.includes(identifier) : text.includes(fold(term).trim());
  }).length;
}

/** The leak check of a run: every name and identifier hidden in every request. Nothing to measure is a failure. */
export function leakCheck(results: readonly { readonly leaks: number }[]): Check {
  const total = results.reduce((sum, result) => sum + result.leaks, 0);
  return {
    name: 'Names and identifiers left in what was sent',
    value: String(total),
    target: '0',
    pass: results.length > 0 && total === 0,
  };
}

/** The error of a fixture that was not sent because the redactor left something. */
export const leakError = (leaks: number): string =>
  `not sent: redaction left ${leaks} name(s) or identifier(s)`;

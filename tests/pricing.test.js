import { describe, expect, test } from '@jest/globals';
import {
    normalizeDiscountPercent,
    computeEffectivePriceCents,
    computeEffectivePrice
} from '../src/utils/pricing.js';

describe('normalizeDiscountPercent', () => {
    test('accepts whole numbers 0..99', () => {
        expect(normalizeDiscountPercent(0)).toBe(0);
        expect(normalizeDiscountPercent(15)).toBe(15);
        expect(normalizeDiscountPercent(99)).toBe(99);
    });

    test('normalizes invalid, negative, fractional, or out-of-range values to 0', () => {
        expect(normalizeDiscountPercent(undefined)).toBe(0);
        expect(normalizeDiscountPercent(null)).toBe(0);
        expect(normalizeDiscountPercent(-5)).toBe(0);
        expect(normalizeDiscountPercent(100)).toBe(0);
        expect(normalizeDiscountPercent(12.5)).toBe(0);
        expect(normalizeDiscountPercent('20')).toBe(0);
        expect(normalizeDiscountPercent(NaN)).toBe(0);
    });
});

describe('computeEffectivePriceCents & computeEffectivePrice', () => {
    test('returns full price when discount_percent is 0 or invalid', () => {
        expect(computeEffectivePriceCents('4.99', 0)).toBe(499);
        expect(computeEffectivePrice('4.99', 0)).toBe('4.99');
        expect(computeEffectivePrice('4.99', undefined)).toBe('4.99');
        expect(computeEffectivePrice(12.5, null)).toBe('12.50');
    });

    test('calculates exact integer-cent discounted prices without IEEE-754 float drift', () => {
        // $4.99 * 0.80 = 3.992 -> 399 cents -> "3.99"
        expect(computeEffectivePriceCents('4.99', 20)).toBe(399);
        expect(computeEffectivePrice('4.99', 20)).toBe('3.99');

        // $19.99 * 0.85 = 16.9915 -> 1699 cents -> "16.99"
        expect(computeEffectivePriceCents('19.99', 15)).toBe(1699);
        expect(computeEffectivePrice('19.99', 15)).toBe('16.99');

        // $10.00 @ 99% off -> 10 cents -> "0.10"
        expect(computeEffectivePriceCents('10.00', 99)).toBe(10);
        expect(computeEffectivePrice('10.00', 99)).toBe('0.10');

        // $0.01 @ 50% off -> 0.5 cents rounds to 1 cent -> "0.01"
        expect(computeEffectivePriceCents('0.01', 50)).toBe(1);
        expect(computeEffectivePrice('0.01', 50)).toBe('0.01');
    });
});

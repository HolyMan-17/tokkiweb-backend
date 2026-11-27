export function normalizeDiscountPercent(value) {
    if (typeof value !== 'number' || !Number.isInteger(value)) {
        return 0;
    }
    if (value < 0 || value > 99) {
        return 0;
    }
    return value;
}

export function computeEffectivePriceCents(basePrice, discountPercent = 0) {
    const base = typeof basePrice === 'number' ? basePrice : Number(basePrice);
    if (!Number.isFinite(base) || base <= 0) {
        return 0;
    }
    const baseCents = Math.round(base * 100);
    const pct = normalizeDiscountPercent(
        typeof discountPercent === 'string' && discountPercent.trim() !== ''
            ? Number(discountPercent)
            : discountPercent
    );
    return Math.round((baseCents * (100 - pct)) / 100);
}

export function computeEffectivePrice(basePrice, discountPercent = 0) {
    return (computeEffectivePriceCents(basePrice, discountPercent) / 100).toFixed(2);
}

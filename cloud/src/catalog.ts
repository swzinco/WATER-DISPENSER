// What the machine sells. Prices are in paise (₹1 = 100 paise), as Razorpay expects.

export type Volume = 250 | 500 | 1000;

export type Product = {
  ml: Volume;
  amountPaise: number;
  /** Longest a dispense of this volume may take after the machine accepts it (ARCHITECTURE §4, T_max). */
  maxDispenseMs: number;
};

export const PRODUCTS: readonly Product[] = [
  { ml: 250, amountPaise: 300, maxDispenseMs: 60_000 },
  { ml: 500, amountPaise: 500, maxDispenseMs: 90_000 },
  { ml: 1000, amountPaise: 1000, maxDispenseMs: 150_000 },
];

export function productFor(ml: number): Product | undefined {
  return PRODUCTS.find((p) => p.ml === ml);
}

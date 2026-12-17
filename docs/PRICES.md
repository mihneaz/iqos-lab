# Stick pack prices (for the "Spent" stat)

Price of one pack of 20 TEREA / HEETS sticks, looked up 2026-12-14. Shop prices vary by
variant; the user can pick another country from the list (choice saved in the browser). Table lives in
`src/lib/device/prices.ts`.

| Country | Pack of 20 | Source |
|---|---|---|
| Denmark | 53 DKK | [prej.dk (Spar)](https://prej.dk/produkt/terea-turquoise-37250); [IQOS DK shop](https://dk.iqos.com/da/shop/tobak-og-andre/terea-og-heets) cartons 500–530 kr |
| Germany | 7.80 EUR | [2Firsts](https://www.2firsts.com/news/product--philip-morris-launches-terea-bold-red-and-bold-black-in-germany-with-level-10-tobacco-intensity-at-8-per-pack) |
| Italy | 5.50 EUR (TEREA and HEETS) | [narnay.com, ADM list 5 Nov 2026](https://narnay.com/iqos-glo-in-italy/) |
| Japan | 640 JPY (from 1 Oct 2026) | [smok.to, citing PM Japan](https://smok.to/guides/heated-tobacco-japan-iqos-ploom-glo/) |

Not found reliably: UK, Poland, France (HEETS), most other countries. Visitors there pick the
nearest listed country.

Country guess: browser time zone, then the browser language's region. No IP lookup, so no
request leaves the page.

Spent = lifetime sticks ÷ 20 × pack price, at today's price (past price rises not counted).

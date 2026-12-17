# AI Trading Analyst v7

دستیار تحلیلی چندبازاری فارسی‌زبان — کاملاً کلاینت‌محور، بدون سرور، بدون کلید API.

## منابع داده (همه تأییدشده و تست‌شده)

| دارایی | منبع | نوع داده | CORS |
|---|---|---|---|
| **کریپتو** (BTC, ETH, SOL, BNB, XRP) | Binance `/api/v3/klines` | OHLCV 1h/4h/1d | ✅ |
| **XAU (طلا)** | `xaus.com/api/v1/chart?symbol=gold` | OHLCV چندتایم‌فریمی | ✅ |
| **XAG (نقره)** | `xaus.com/api/v1/chart?symbol=silver` | OHLCV | ✅ |
| **WTI (نفت)** | `xaus.com/api/v1/chart?symbol=oil` | OHLCV | ✅ |
| **DXY (شاخص دلار)** | FRED `fredgraph.csv?id=DTWEXAFEGS` | روزانه | ✅ |
| **ایران** (طلا، سکه، دلار) | `iran-market.github.io` (popular + history) | قیمت + OHLC روزانه | ✅ |
| **تقویم اقتصادی** | `biquote.io/api/calendar/upcoming?importance=high` | رویدادهای High Impact | ✅ |

**نکته:** `xaus-api` قرارداد `data_state` دارد و هرگز داده جعلی تولید نمی‌کند؛ در صورت قطعی upstream، `stale` یا `503` برمی‌گرداند.

## نصب و اجرا

### اجرای لوکال
```bash
cd ata-v7
npx serve .
# یا
python3 -m http.server 8080
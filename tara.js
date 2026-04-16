// tara.js - V93 Autonomous Headless Engine
const WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL;

// --- MATH & INDICATOR ENGINE ---
const calcRSI = (closes, periods = 14) => {
    if (closes.length < periods + 1) return 50;
    let gains = 0, losses = 0;
    for (let i = 1; i <= periods; i++) {
        const diff = closes[i] - closes[i - 1];
        if (diff > 0) gains += diff;
        else losses -= diff;
    }
    let avgGain = gains / periods;
    let avgLoss = losses / periods;
    for (let i = periods + 1; i < closes.length; i++) {
        const diff = closes[i] - closes[i - 1];
        avgGain = (avgGain * (periods - 1) + Math.max(diff, 0)) / periods;
        avgLoss = (avgLoss * (periods - 1) + Math.max(-diff, 0)) / periods;
    }
    return avgLoss === 0 ? 100 : 100 - (100 / (1 + (avgGain / avgLoss)));
};

const calcATR = (klines, periods = 14) => {
    if (klines.length < periods + 1) return 0;
    let trSum = 0;
    for (let i = klines.length - periods; i < klines.length; i++) {
        const high = klines[i].h;
        const low = klines[i].l;
        const prevClose = klines[i - 1].c;
        const tr = Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
        trSum += tr;
    }
    return trSum / periods;
};

// --- DATA FETCHING & CVD REVERSE-ENGINEERING ---
async function fetchMarketData() {
    // Fetch 15m Klines for structure
    const res15m = await fetch('https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=15m&limit=100');
    const data15m = await res15m.json();
    
    // Fetch 1m Klines for high-res velocity and CVD proxy
    const res1m = await fetch('https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1m&limit=30');
    const data1m = await res1m.json();

    const parseKlines = (data) => data.map(d => ({
        t: d[0], o: parseFloat(d[1]), h: parseFloat(d[2]), l: parseFloat(d[3]), c: parseFloat(d[4]), 
        v: parseFloat(d[5]), qv: parseFloat(d[7]), takerBuyQv: parseFloat(d[9])
    }));

    const klines15m = parseKlines(data15m);
    const klines1m = parseKlines(data1m);
    
    // Calculate 30-minute CVD (Cumulative Volume Delta)
    let cvd = 0;
    klines1m.forEach(k => {
        const takerSellQv = k.qv - k.takerBuyQv; 
        cvd += (k.takerBuyQv - takerSellQv); 
    });

    return { klines15m, klines1m, cvd };
}

// --- CORE V93 PHYSICS LOGIC ---
async function runEngine() {
    console.log("Waking Tara up...");
    if (!WEBHOOK_URL) {
        console.error("ERROR: No Discord Webhook URL provided.");
        return;
    }

    try {
        const { klines15m, klines1m, cvd } = await fetchMarketData();
        const currentPrice = klines1m[klines1m.length - 1].c;
        const closes = klines15m.map(k => k.c);
        
        const rsi = calcRSI(closes);
        const atr = calcATR(klines15m);
        const atrBps = (atr / currentPrice) * 10000;

        // Velocity Kinematics
        const getPriceAgo = (minsAgo) => klines1m[Math.max(0, klines1m.length - 1 - minsAgo)].c;
        const v1m_bps = ((currentPrice - getPriceAgo(1)) / currentPrice) * 10000;
        const v5m_bps = ((currentPrice - getPriceAgo(5)) / currentPrice) * 10000;
        const v15m_bps = ((currentPrice - getPriceAgo(15)) / currentPrice) * 10000;

        let baseProb = 50;
        let regime = "RANGE/CHOP";
        
        // Kinematic Weighting
        baseProb += v1m_bps * 0.8 + v5m_bps * 0.5 + v15m_bps * 0.3;

        // V93 Regime Detection
        let upThreshold = 68;
        let downThreshold = 32;
        let color = 10181046; // Neutral Gray

        const isCleanTrendUp = v5m_bps > 5 && cvd > 1000000 && atrBps < 30;
        const isCleanTrendDn = v5m_bps < -5 && cvd < -1000000 && atrBps < 30;
        const isCrazyMarket = atrBps > 45;

        if (isCleanTrendUp) { regime = "TRENDING UP"; upThreshold = 64; }
        if (isCleanTrendDn) { regime = "TRENDING DOWN"; downThreshold = 36; }
        if (isCrazyMarket) { regime = "HIGH VOL CHOP"; upThreshold = 75; downThreshold = 25; }

        let posterior = Math.max(1, Math.min(99, baseProb));
        let prediction = "SIT OUT";

        if (posterior >= upThreshold) { prediction = "UP - LOCKED"; color = 3404125; } // Green
        else if (posterior <= downThreshold) { prediction = "DOWN - LOCKED"; color = 16478549; } // Red

        // Kelly Sizing
        const currentOdds = prediction.includes("UP") ? posterior : (100 - posterior);
        let kellyText = "N/A";
        if (prediction !== "SIT OUT") {
            const k = ((currentOdds/100 * 1) - (1 - currentOdds/100)) / 1; // Assuming 1:1 risk/reward
            kellyText = `${Math.max(0, (k / 2) * 100).toFixed(1)}%`;
        }

        // Fire to Discord
        const payload = {
            username: "Tara Terminal V93 (Headless)",
            avatar_url: "https://i.imgur.com/8nLFCVP.png",
            embeds: [{
                title: `🚨 TARA SIGNAL: ${prediction}`,
                color: color,
                fields: [
                    { name: "Spot Price", value: `$${currentPrice.toFixed(2)}`, inline: true },
                    { name: "Regime", value: regime, inline: true },
                    { name: "Volatility (ATR)", value: `${atrBps.toFixed(1)} bps`, inline: true },
                    { name: "Confidence", value: `${currentOdds.toFixed(1)}%`, inline: true },
                    { name: "30m Volume Delta", value: `$${(cvd/1000000).toFixed(2)}M`, inline: true },
                    { name: "Kelly Risk Size", value: kellyText, inline: true }
                ],
                footer: { text: "Renaissance Autonomous Engine" },
                timestamp: new Date().toISOString()
            }]
        };

        // Only broadcast if there is a locked signal or a major regime shift
        if (prediction !== "SIT OUT" || isCrazyMarket) {
            await fetch(WEBHOOK_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            console.log("Payload delivered to Discord.");
        } else {
            console.log("No lock. Sitting out. Data recorded.");
        }

    } catch (e) {
        console.error("Tara Engine Failure:", e);
    }
}

runEngine();
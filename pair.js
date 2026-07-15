import express from "express";
import fs from "fs";
import pino from "pino";
import zlib from "zlib"; // ✅ Add this for compression
import {
    makeWASocket,
    useMultiFileAuthState,
    delay,
    makeCacheableSignalKeyStore,
    Browsers,
    jidNormalizedUser,
    fetchLatestBaileysVersion,
} from "@whiskeysockets/baileys";
import pn from "awesome-phonenumber";
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const router = express.Router();

/* ===== SESSION GENERATOR - COMPATIBLE WITH ELEPHANTMD ===== */
async function generateShortSession(credsPath) {
    try {
        // Read the creds.json file
        const credsData = fs.readFileSync(credsPath, 'utf-8');
        
        // ✅ COMPRESS with gzip (matching your bot's format)
        const compressed = zlib.gzipSync(credsData);
        
        // ✅ Encode to base64
        const base64Creds = compressed.toString('base64');
        
        // ✅ Use your bot's prefix
        const sessionId = `ElephantMD!`;
        
        // Return the complete session
        return {
            sessionId: sessionId,
            encodedData: base64Creds,
            completeSession: `${sessionId}${base64Creds}`
        };
    } catch (error) {
        console.error("Error generating session:", error);
        return null;
    }
}

/* ===== HELPERS ===== */
function rm(p) {
    try { 
        if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true }); 
    } catch(e) {
        console.log("Cleanup error:", e);
    }
}

/* ===== ROUTE ===== */
router.get("/", async (req, res) => {
    let num = (req.query.number || "").replace(/[^0-9]/g, "");
    if (!num) return res.status(400).send({ code: "Number required" });

    const phone = pn("+" + num);
    if (!phone.isValid()) return res.status(400).send({ code: "Invalid number" });
    num = phone.getNumber("e164").replace("+", "");

    const dir = "./session" + num;
    rm(dir);

    async function start() {
        const { state, saveCreds } = await useMultiFileAuthState(dir);
        const { version } = await fetchLatestBaileysVersion();

        const sock = makeWASocket({
            version,
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, pino({ level: "fatal" })),
            },
            logger: pino({ level: "fatal" }),
            browser: Browsers.windows("Chrome"),
            printQRInTerminal: false,
            markOnlineOnConnect: false,
        });

        sock.ev.on("creds.update", saveCreds);

        sock.ev.on("connection.update", async ({ connection, lastDisconnect }) => {
            if (connection === "open") {
                try {
                    // Wait for creds to be saved
                    await delay(3000);
                    
                    // Path to creds.json
                    const credsPath = join(dir, 'creds.json');
                    
                    // ✅ Generate session compatible with ElephantMD
                    const sessionInfo = await generateShortSession(credsPath);
                    
                    if (!sessionInfo) {
                        throw new Error("Failed to generate session");
                    }

                    const jid = jidNormalizedUser(num + "@s.whatsapp.net");

                    // ✅ 1️⃣ Send the COMPLETE session (ElephantMD! + base64 compressed data)
                    await sock.sendMessage(jid, { 
                        text: sessionInfo.completeSession
                    });

                    // 2️⃣ Wait 2 seconds
                    await delay(2000);

                    // 3️⃣ Send bot info with session details
                    const fakeVCardQuoted = {
                        key: {
                            fromMe: false,
                            participant: "0@s.whatsapp.net",
                            remoteJid: "status@broadcast"
                        },
                        message: {
                            contactMessage: {
                                displayName: "🐘 ElephantMD",
                                vcard: `BEGIN:VCARD
VERSION:3.0
FN:🐘 ElephantMD
ORG:ElephantMD Official;
TEL;type=CELL;type=VOICE;waid=13135550002:+13135550002
END:VCARD`
                            }
                        }
                    };

                    const caption = `
╭─━─━─≪ • 🐘 *ELEPHANTMD* • ≫─━─━─╮
│
│ 👑 *Owner* : Your Name
│ 🤖 *Bot* : ElephantMD
│ ⚡ *Prefix* : .
│ 📡 *Status* : ✅ Online
│ 📦 *Version* : 1.0.0
│
╰─━─━─━─━─━─━─━─━─━─━─╯

✅ *Session Generated!*

📋 *Your Session ID:*
\`${sessionInfo.completeSession.substring(0, 50)}...\`

💾 *Save this session in your config.js:*
\`sessionID: '${sessionInfo.completeSession}'\`

⚠️ *Keep this session secret!*
                    `;

                    await sock.sendMessage(
                        jid,
                        {
                            image: { url: "https://files.catbox.moe/16i1l7.jpg" },
                            caption,
                            contextInfo: {
                                mentionedJid: [jid],
                                forwardingScore: 999,
                                isForwarded: true,
                                forwardedNewsletterMessageInfo: {
                                    newsletterJid: "120363348739987203@newsletter",
                                    newsletterName: "🐘 ElephantMD Official",
                                    serverMessageId: 143
                                }
                            }
                        },
                        { quoted: fakeVCardQuoted }
                    );

                    // Also send the full session as a separate message for easy copying
                    await delay(1000);
                    await sock.sendMessage(jid, { 
                        text: `📋 *FULL SESSION ID (Copy this)*\n\n${sessionInfo.completeSession}\n\n⚠️ Keep this secret!`
                    });

                    // 4️⃣ Cleanup
                    await delay(2000);
                    rm(dir);
                    
                    // Exit gracefully
                    setTimeout(() => {
                        process.exit(0);
                    }, 1000);
                    
                } catch (err) {
                    console.error("❌ Error in pairing process:", err);
                    rm(dir);
                    
                    // Try to send error to user
                    try {
                        const jid = jidNormalizedUser(num + "@s.whatsapp.net");
                        await sock.sendMessage(jid, { 
                            text: "❌ Error generating session. Please try again." 
                        });
                    } catch(e) {}
                    
                    process.exit(1);
                }
            }

            if (connection === "close") {
                const c = lastDisconnect?.error?.output?.statusCode;
                if (c !== 401) {
                    setTimeout(() => start(), 2000);
                }
            }
        });

        if (!sock.authState.creds.registered) {
            await delay(3000);
            try {
                let code = await sock.requestPairingCode(num);
                code = code?.match(/.{1,4}/g)?.join("-") || code;
                if (!res.headersSent) {
                    res.send({ 
                        success: true, 
                        code: code,
                        message: "Pairing code generated! Check your WhatsApp for the session."
                    });
                }
            } catch(err) {
                console.error("Pairing error:", err);
                if (!res.headersSent) {
                    res.status(503).send({ 
                        code: "PAIR_FAIL", 
                        error: err.message 
                    });
                }
                rm(dir);
                process.exit(1);
            }
        }
    }

    start();
});

/* ===== SAFETY ===== */
process.on("uncaughtException", (err) => {
    const e = String(err);
    if (e.includes("conflict") || e.includes("not-authorized") || e.includes("Timed Out")) return;
    console.error("Crash:", err);
});

process.on("unhandledRejection", (err) => {
    console.error("Unhandled Rejection:", err);
});

export default router;
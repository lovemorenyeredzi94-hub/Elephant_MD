import express from "express";
import fs from "fs";
import pino from "pino";
import zlib from "zlib";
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

/* ===== SESSION GENERATOR ===== */
async function generateShortSession(credsPath) {
    try {
        const credsData = fs.readFileSync(credsPath, 'utf-8');
        const compressed = zlib.gzipSync(credsData);
        const base64Creds = compressed.toString('base64');
        const sessionId = `ElephantMD!`;
        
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
                    await delay(3000);
                    
                    const credsPath = join(dir, 'creds.json');
                    const sessionInfo = await generateShortSession(credsPath);
                    
                    if (!sessionInfo) {
                        throw new Error("Failed to generate session");
                    }

                    const jid = jidNormalizedUser(num + "@s.whatsapp.net");

                    // ============================================
                    // ✅ 1️⃣ SEND SESSION ID (ONLY ONCE)
                    // ============================================
                    await sock.sendMessage(jid, { 
                        text: sessionInfo.completeSession
                    });

                    // ============================================
                    // ✅ 2️⃣ SEND SESSION AS FILE
                    // ============================================
                    const tempFile = `./session_${num}.txt`;
                    fs.writeFileSync(tempFile, sessionInfo.completeSession);
                    
                    await sock.sendMessage(jid, {
                        document: fs.readFileSync(tempFile),
                        fileName: `session_${num}.txt`,
                        mimetype: 'text/plain'
                    });
                    
                    fs.unlinkSync(tempFile);

                    // ============================================
                    // ✅ 3️⃣ SEND WELCOME MESSAGE (WITHOUT SESSION)
                    // ============================================
                    const fakeVCardQuoted = {
                        key: {
                            fromMe: false,
                            participant: "0@s.whatsapp.net",
                            remoteJid: "status@broadcast"
                        },
                        message: {
                            contactMessage: {
                                displayName: "Elephant-MD",
                                vcard: `BEGIN:VCARD
VERSION:3.0
FN:🐘 Elephant-MD
ORG:Elephant-MD Official;
TEL;type=CELL;type=VOICE;waid=263782313021 :+263782313021
END:VCARD`
                            }
                        }
                    };

                    const welcomeMessage = `
╭─━─━─≪ • *ELEPHANT-MD* • ≫─━─━─╮
│
│  👋 *Welcome to ElephantMD!*
│
│  ✅ Your session has been generated.
│  📱 Number: ${num}
│  🤖 Bot: Elephant-MD
│  ⚡ Prefix: .
│
│  📋 Your session has been sent as:
│  • A text message above
│  • A file attachment
│
│  💾 *How to use:*
│  1️⃣ Save the session string
│  2️⃣ Paste in config.js
│  3️⃣ Start your bot
│
╰─━─━─━─━─━─━─━─━─━─━─╯
                    `;

                    await sock.sendMessage(
                        jid,
                        {
                            image: { url: "https://files.catbox.moe/ed0968.jpg" },
                            caption: welcomeMessage,
                            contextInfo: {
                                mentionedJid: [jid],
                                forwardingScore: 999,
                                isForwarded: true,
                                forwardedNewsletterMessageInfo: {
                                    newsletterJid: "120363426745883545@newsletter",
                                    newsletterName: "𝗜𝗖𝗢𝗡-𝗫 𝗠𝗗 𝗨𝗣𝗗𝗔𝗧𝗘𝗦",
                                    serverMessageId: 143
                                }
                            }
                        },
                        { quoted: fakeVCardQuoted }
                    );

                    // ============================================
                    // ✅ CLEANUP
                    // ============================================
                    await delay(2000);
                    rm(dir);
                    
                    setTimeout(() => {
                        process.exit(0);
                    }, 1000);
                    
                } catch (err) {
                    console.error("❌ Error in pairing process:", err);
                    rm(dir);
                    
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

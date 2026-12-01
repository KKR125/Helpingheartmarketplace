const crypto = require("crypto");
const PURPOSES = {
  listing: { presetEnv: "CLOUDINARY_IMAGE_UPLOAD_PRESET", folder: "listings" },
  profile: { presetEnv: "CLOUDINARY_IMAGE_UPLOAD_PRESET", folder: "profiles" },
  chat: { presetEnv: "CLOUDINARY_CHAT_UPLOAD_PRESET", folder: "chat" }
};
module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed." });
  const origin = req.headers.origin;
  if (origin && origin !== "https://helpingheartmarketplace.vercel.app") {
    return res.status(403).json({ error: "This website is not allowed to request uploads." });
  }
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;
  if (!cloudName || !apiKey || !apiSecret) {
    return res.status(503).json({ error: "Upload service is not configured yet. Ask the project administrator to finish setup." });
  }
  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const idToken = body.idToken, purpose = body.purpose, config = PURPOSES[purpose];
    if (typeof idToken !== "string" || idToken.length < 100 || idToken.length > 5000 || !config) {
      return res.status(400).json({ error: "A valid sign-in and upload purpose are required." });
    }
    const tokenParts = idToken.split(".");
    if (tokenParts.length !== 3) return res.status(401).json({ error: "Please sign in again." });
    const tokenHeader = JSON.parse(Buffer.from(tokenParts[0], "base64url").toString("utf8"));
    const claims = JSON.parse(Buffer.from(tokenParts[1], "base64url").toString("utf8"));
    const now = Math.floor(Date.now() / 1000);
    if (tokenHeader.alg !== "RS256" || !tokenHeader.kid ||
        claims.aud !== "helpingheartmarketplace" ||
        claims.iss !== "https://securetoken.google.com/helpingheartmarketplace" ||
        typeof claims.sub !== "string" || !claims.sub ||
        !Number.isFinite(claims.exp) || claims.exp <= now ||
        !Number.isFinite(claims.iat) || claims.iat > now + 60) {
      return res.status(401).json({ error: "Your sign-in has expired. Please sign in again." });
    }
    const keyResponse = await fetch("https://www.googleapis.com/identitytoolkit/v3/relyingparty/publicKeys");
    if (!keyResponse.ok) throw new Error("Could not retrieve Firebase signing certificates.");
    const certs = await keyResponse.json();
    const cert = certs[tokenHeader.kid];
    if (!cert) return res.status(401).json({ error: "Your sign-in could not be verified. Please sign in again." });
    const verifier = crypto.createVerify("RSA-SHA256");
    verifier.update(tokenParts[0] + "." + tokenParts[1]);
    verifier.end();
    if (!verifier.verify(cert, Buffer.from(tokenParts[2], "base64url"))) {
      return res.status(401).json({ error: "Your sign-in could not be verified. Please sign in again." });
    }
    const uid = claims.sub;
    const uploadPreset = process.env[config.presetEnv];
    if (!uploadPreset) return res.status(503).json({ error: "The Cloudinary upload preset is not configured." });
    const folder = "helpingheart_marketplace/" + uid + "/" + config.folder;
    const timestamp = Math.floor(Date.now() / 1000);
    const params = { folder, timestamp, upload_preset: uploadPreset };
    const toSign = Object.keys(params).sort().map(key => key + "=" + params[key]).join("&");
    const signature = crypto.createHash("sha1").update(toSign + apiSecret).digest("hex");
    return res.status(200).json({ cloudName, apiKey, timestamp, signature, folder, uploadPreset });
  } catch (error) {
    return res.status(500).json({ error: "Could not prepare the upload. Please try again." });
  }
};
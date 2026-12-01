const crypto = require("crypto");

const PURPOSES = {
  listing: { folder: "listings" },
  profile: { folder: "profiles" },
  chat: { folder: "chat" }
};

let signingCertificates = null;
let certificatesExpireAt = 0;

async function getFirebaseSigningCertificates() {
  if (signingCertificates && Date.now() < certificatesExpireAt) {
    return signingCertificates;
  }

  const response = await fetch(
    "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com"
  );

  if (!response.ok) {
    throw new Error("Firebase signing certificates are temporarily unavailable.");
  }

  const certificates = await response.json();
  const cacheControl = response.headers.get("cache-control") || "";
  const maxAgeMatch = cacheControl.match(/max-age=(\\d+)/i);
  const maxAgeSeconds = maxAgeMatch ? Number(maxAgeMatch[1]) : 300;

  signingCertificates = certificates;
  certificatesExpireAt = Date.now() + Math.max(60, Math.min(maxAgeSeconds, 3600)) * 1000;

  return signingCertificates;
}

async function verifyFirebaseIdToken(idToken) {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new Error("Malformed Firebase token.");

  const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  const now = Math.floor(Date.now() / 1000);
  const projectId = "helpingheartmarketplace";

  if (
    header.alg !== "RS256" ||
    typeof header.kid !== "string" ||
    claims.aud !== projectId ||
    claims.iss !== "https://securetoken.google.com/" + projectId ||
    typeof claims.sub !== "string" ||
    claims.sub.length === 0 ||
    claims.sub.length > 128 ||
    !Number.isFinite(claims.exp) ||
    claims.exp <= now ||
    !Number.isFinite(claims.iat) ||
    claims.iat > now + 60 ||
    (Number.isFinite(claims.nbf) && claims.nbf > now) ||
    !Number.isFinite(claims.auth_time) ||
    claims.auth_time > now + 60
  ) {
    throw new Error("Firebase token claims are invalid or expired.");
  }

  const certificates = await getFirebaseSigningCertificates();
  const certificate = certificates[header.kid];

  if (typeof certificate !== "string") {
    signingCertificates = null;
    certificatesExpireAt = 0;
    throw new Error("Firebase signing key was not found.");
  }

  const verifier = crypto.createVerify("RSA-SHA256");
  verifier.update(parts[0] + "." + parts[1]);
  verifier.end();

  const valid = verifier.verify(
    certificate,
    Buffer.from(parts[2], "base64url")
  );

  if (!valid) throw new Error("Firebase token signature is invalid.");

  return claims.sub;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed." });
  }

  const origin = req.headers.origin;
  if (origin && origin !== "https://helpingheartmarketplace.vercel.app") {
    return res.status(403).json({ error: "This website is not allowed to request uploads." });
  }

  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;

  if (!cloudName || !apiKey || !apiSecret) {
    return res.status(503).json({
      error: "Cloudinary is not configured. Check CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET."
    });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const idToken = body.idToken;
    const purpose = body.purpose;
    const config = PURPOSES[purpose];

    if (
      typeof idToken !== "string" ||
      idToken.length < 100 ||
      idToken.length > 5000 ||
      !config
    ) {
      return res.status(400).json({
        error: "A valid sign-in and upload purpose are required."
      });
    }

    let uid;
    try {
      uid = await verifyFirebaseIdToken(idToken);
    } catch (error) {
      console.error("Firebase upload-token verification failed:", error.message);
      return res.status(401).json({
        error: "Your sign-in could not be verified. Please sign in again."
      });
    }

    const folder = "helpingheart_marketplace/" + uid + "/" + config.folder;
    const timestamp = Math.floor(Date.now() / 1000);
    const params = { folder, timestamp };
    const toSign = Object.keys(params)
      .sort()
      .map(key => key + "=" + params[key])
      .join("&");

    const signature = crypto
      .createHash("sha1")
      .update(toSign + apiSecret)
      .digest("hex");

    return res.status(200).json({
      cloudName,
      apiKey,
      timestamp,
      signature,
      folder
    });
  } catch (error) {
    console.error("Cloudinary signature generation failed:", error.message);
    return res.status(500).json({
      error: "Could not prepare the upload. Please try again."
    });
  }
};

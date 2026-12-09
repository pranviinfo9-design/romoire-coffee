import crypto from 'crypto';

/**
 * Airpay Payment Gateway helper (Server-Side SDK / Standard Checkout)
 */

export function getAirpayConfig() {
  const merchantId = process.env.AIRPAY_MERCHANT_ID || '';
  const username = process.env.AIRPAY_USERNAME || '';
  const password = process.env.AIRPAY_PASSWORD || '';
  const apiKey = process.env.AIRPAY_API_KEY || '';
  const clientId = process.env.AIRPAY_CLIENT_ID || '';
  const secretKey = process.env.AIRPAY_SECRET_KEY || '';
  const env = (process.env.AIRPAY_ENV || 'sandbox').toLowerCase();
  const paymentUrl =
    process.env.AIRPAY_PAYMENT_URL || 'https://payments.airpay.co.in/pay/index.php';
  const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000').replace(
    /\/+$/,
    ''
  );

  return {
    merchantId,
    username,
    password,
    apiKey,
    clientId,
    secretKey,
    env,
    paymentUrl,
    siteUrl,
  };
}

export function isAirpayConfigured(config = getAirpayConfig()) {
  return Boolean(
    config.merchantId &&
      config.username &&
      config.password &&
      (config.secretKey || config.apiKey)
  );
}

/**
 * Private key: SHA-256(secret + "@" + username + ":|:" + password)
 */
export function generatePrivateKey(secret, username, password) {
  return crypto
    .createHash('sha256')
    .update(`${secret}@${username}:|:${password}`)
    .digest('hex');
}

/**
 * Current date in YYYY-MM-DD (IST - Asia/Kolkata, matching Airpay servers)
 */
function getAirpayDate() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

/**
 * Standard Airpay Checksum:
 * key = SHA-256(username + "~:~" + password)
 * alldata = buyerEmail + buyerFirstName + buyerLastName + buyerAddress + buyerCity + buyerState + buyerCountry + amount + orderid
 * checksum = SHA-256(key + "@" + alldata + YYYY-MM-DD)
 */
export function generateChecksum(fields, username, password) {
  const key = crypto
    .createHash('sha256')
    .update(`${username}~:~${password}`)
    .digest('hex');

  const alldata =
    (fields.buyerEmail || '') +
    (fields.buyerFirstName || '') +
    (fields.buyerLastName || '') +
    (fields.buyerAddress || '') +
    (fields.buyerCity || '') +
    (fields.buyerState || '') +
    (fields.buyerCountry || '') +
    (fields.amount || '') +
    (fields.orderid || '');

  return crypto
    .createHash('sha256')
    .update(`${key}@${alldata}${getAirpayDate()}`)
    .digest('hex');
}
/**
 * Unsigned 32-bit CRC32 (matches PHP crc32() / Airpay ap_SecureHash)
 */
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32Unsigned(input) {
  const buf = Buffer.from(String(input), 'utf8');
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(10);
}

/**
 * Sanitize text for Airpay fields (alphanumeric + spaces)
 */
function sanitizeText(value, maxLen = 50) {
  return String(value || '')
    .replace(/[^a-zA-Z0-9\s,.-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Build signed Airpay hosted checkout form fields for an order
 */
export function buildAirpayFormFields(order, config = getAirpayConfig(), chmod = '') {
  const fullName = sanitizeText(order.customer?.name || 'Customer', 60);
  const nameParts = fullName.split(' ');
  const buyerFirstName = nameParts[0] || 'Customer';
  const buyerLastName = nameParts.slice(1).join(' ') || buyerFirstName;

  const amount = Number(order.pricing?.total || 0).toFixed(2);
  const phone = String(order.customer?.phone || '')
    .replace(/[^\d]/g, '')
    .slice(-15);

  const privatekey = generatePrivateKey(
    config.apiKey || config.secretKey,
    config.username,
    config.password
  );

  const fields = {
    buyerEmail: String(order.customer?.email || '').trim().slice(0, 50),
    buyerPhone: phone,
    buyerFirstName: buyerFirstName.slice(0, 50),
    buyerLastName: buyerLastName.slice(0, 50),
    buyerAddress: sanitizeText(order.shipping?.address || '', 50),
    buyerCity: sanitizeText(order.shipping?.city || '', 50),
    buyerState: sanitizeText(order.shipping?.state || '', 50),
    buyerCountry: 'India',
    buyerPinCode: String(order.shipping?.pincode || '').replace(/[^\d]/g, '').slice(0, 8),
    orderid: String(order.orderNumber || '').slice(0, 25),
    amount,
    currency: '356',
    isocurrency: 'INR',
    mercid: String(config.merchantId),
    privatekey,
    kittype: 'inline',
    chmod: chmod || '',
    customvar: `orderId=${order._id || ''}`,
    mer_dom: Buffer.from(config.siteUrl).toString('base64'),
  };

  fields.checksum = generateChecksum(fields, config.username, config.password);

  return fields;
}

/**
 * Verify Airpay Response / IPN callback payload
 */
export function verifyAirpayResponse(payload = {}, config = getAirpayConfig()) {
  const transactionId = String(payload.TRANSACTIONID || '').trim();
  const apTransactionId = String(payload.APTRANSACTIONID || '').trim();
  const amount = String(payload.AMOUNT || '').trim();
  const transactionStatus = String(payload.TRANSACTIONSTATUS || '').trim();
  const message = String(payload.MESSAGE || '').trim();
  const receivedHash = String(payload.ap_SecureHash || '').trim();
  const chmod = String(payload.CHMOD || '').trim().toLowerCase();
  const customerVpa = String(payload.CUSTOMERVPA || payload.CUSTOMER_VPA || '').trim();

  const baseString = `${transactionId}:${apTransactionId}:${amount}:${transactionStatus}:${message}:${config.merchantId}:${config.username}`;
  const expectedStandard = crc32Unsigned(baseString);
  const expectedUpi = customerVpa
    ? crc32Unsigned(`${baseString}:${customerVpa}`)
    : null;

  const isHashValid =
    Boolean(receivedHash) &&
    (receivedHash === expectedStandard ||
      (chmod === 'upi' && expectedUpi && receivedHash === expectedUpi));

  const isSuccess = isHashValid && transactionStatus === '200';

  return {
    isHashValid,
    isSuccess,
    transactionId,
    apTransactionId,
    amount,
    transactionStatus,
    message,
    chmod,
  };
}

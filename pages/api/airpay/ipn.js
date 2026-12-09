import connectDB, { isConnected } from '@/lib/mongodb';
import Order from '@/models/Order';
import { getAirpayConfig, verifyAirpayResponse } from '@/lib/airpay';

/**
 * Airpay IPN URL (Server-to-Server Instant Payment Notification)
 * Share this URL with Airpay: <YOUR_DOMAIN>/api/airpay/ipn
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const config = getAirpayConfig();
  const payload = req.body || {};
  const verified = verifyAirpayResponse(payload, config);

  if (!verified.isHashValid || !verified.transactionId) {
    return res.status(400).json({
      success: false,
      error: 'Invalid Airpay IPN signature or missing transaction ID.',
    });
  }

  try {
    await connectDB();
    if (!isConnected()) {
      return res.status(503).json({ success: false, error: 'Database unavailable' });
    }

    const update = {
      'payment.gateway': 'airpay',
      'payment.gatewayStatus': verified.transactionStatus,
      'payment.gatewayMessage': verified.message,
    };

    if (verified.apTransactionId) {
      update['payment.transactionId'] = verified.apTransactionId;
    }

    if (verified.isSuccess) {
      update['payment.status'] = 'paid';
      update['payment.paidAt'] = new Date();
      update.status = 'confirmed';
    } else {
      update['payment.status'] = 'failed';
    }

    await Order.findOneAndUpdate(
      { orderNumber: verified.transactionId },
      { $set: update },
      { new: true }
    );

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error('[Airpay IPN error]', error);
    return res.status(500).json({ success: false, error: 'Internal server error' });
  }
}

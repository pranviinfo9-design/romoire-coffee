import connectDB, { isConnected } from '@/lib/mongodb';
import Order from '@/models/Order';
import { getAirpayConfig, verifyAirpayResponse } from '@/lib/airpay';

/**
 * Airpay Response URL (Browser redirect callback)
 * Share this URL with Airpay: <YOUR_DOMAIN>/api/airpay/response
 */
export default async function handler(req, res) {
  if (req.method !== 'POST' && req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const config = getAirpayConfig();
  const payload = req.method === 'POST' ? req.body || {} : req.query || {};
  const verified = verifyAirpayResponse(payload, config);

  try {
    await connectDB();
    if (isConnected() && verified.transactionId) {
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
    }
  } catch (error) {
    console.error('[Airpay response DB update error]', error);
  }

  const params = new URLSearchParams();
  params.set('airpay_status', verified.isSuccess ? 'success' : 'failed');
  if (verified.transactionId) {
    params.set('order', verified.transactionId);
  }
  if (!verified.isSuccess) {
    params.set(
      'message',
      verified.isHashValid
        ? verified.message || 'Payment was not completed.'
        : 'Payment verification failed.'
    );
  }

  res.writeHead(303, { Location: `/checkout?${params.toString()}` });
  res.end();
}

import mongoose from 'mongoose';

// One line item inside an order. `productId` is a string so it can hold either
// an ObjectId (database product) or a seedId (data/products.json product).
const orderItemSchema = new mongoose.Schema(
  {
    productId: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    price: { type: Number, required: true, min: 0 },
    quantity: { type: Number, required: true, min: 1 },
    category: { type: String, default: '', trim: true },
    storeName: { type: String, default: '', trim: true },
    managerId: { type: String, default: '', trim: true },
    branch: { type: String, default: '', trim: true },
    image: { type: String, default: '' },
  },
  { _id: false }
);

const orderSchema = new mongoose.Schema(
  {
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    customerEmail: { type: String, default: '', trim: true },
    customerName: { type: String, default: '', trim: true },
    items: {
      type: [orderItemSchema],
      validate: [(v) => v.length > 0, 'Order must contain at least one item'],
    },
    totalAmount: { type: Number, required: true, min: 0 },
    deliveryAddress: { type: String, required: true, trim: true },
    branch: { type: String, default: '', trim: true },
    paymentMethod: {
      type: String,
      enum: ['cod', 'virtual_card', 'stripe'],
      default: 'cod',
    },
    paymentStatus: {
      type: String,
      enum: ['pending', 'paid', 'failed'],
      default: 'pending',
    },
    status: {
      type: String,
      enum: ['pending', 'confirmed', 'delivered', 'cancelled'],
      default: 'pending',
    },
    // Demo/checkout-preview orders never touch real stock
    isDummy: { type: Boolean, default: false },
    // Stripe Checkout session that paid for this order (set by /api/payments)
    stripeSessionId: { type: String, default: '', index: true },
  },
  { timestamps: true }
);

export default mongoose.model('Order', orderSchema);

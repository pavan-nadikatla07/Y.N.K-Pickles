import mongoose from 'mongoose';

const deductedItemSchema = new mongoose.Schema(
  {
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Product',
      required: true
    },
    packSizeId: {
      type: String,
      required: true
    },
    packSize: {
      type: String,
      default: ''
    },
    numberOfPacks: {
      type: Number,
      required: true,
      min: 1
    }
  },
  { _id: false }
);

/**
 * Tracks verified order-acceptance stock deductions so duplicate
 * confirmation submissions with the same orderReference cannot
 * deduct inventory more than once.
 */
const stockDeductionSchema = new mongoose.Schema(
  {
    orderReference: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      maxlength: 120
    },
    adminUser: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    items: {
      type: [deductedItemSchema],
      default: []
    },
    notes: {
      type: String,
      trim: true,
      default: ''
    }
  },
  {
    timestamps: true
  }
);

export const StockDeduction = mongoose.model('StockDeduction', stockDeductionSchema);

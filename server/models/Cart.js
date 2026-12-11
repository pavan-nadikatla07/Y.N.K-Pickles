import mongoose from 'mongoose';

const cartItemSchema = new mongoose.Schema(
  {
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Product',
      required: true
    },
    packSizeId: {
      type: String,
      default: 'default',
      trim: true
    },
    packSize: {
      type: String,
      default: '',
      trim: true
    },
    numberOfPacks: {
      type: Number,
      min: [1, 'Number of packs must be at least 1'],
      default: 1
    },
    quantity: {
      type: Number,
      required: true,
      min: [0.001, 'Quantity must be positive']
    }
  },
  { _id: false }
);

const cartSchema = new mongoose.Schema(
  {
    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
      index: true
    },
    items: [cartItemSchema]
  },
  {
    timestamps: true
  }
);

export const Cart = mongoose.model('Cart', cartSchema);

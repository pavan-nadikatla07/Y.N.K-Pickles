import express from 'express';
import {
  getActiveProducts,
  getProductById,
  validateGuestCart
} from '../controllers/productController.js';

const router = express.Router();

router.get('/', getActiveProducts);
router.post('/validate-cart', validateGuestCart);
router.get('/:id', getProductById);

export default router;

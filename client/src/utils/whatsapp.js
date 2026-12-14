import { formatCurrency } from './pricing.js';

/**
 * Builds standard pre-filled WhatsApp order message for Y.N.K Pickles,
 * listing every (productId, packSizeId) entry separately without merging.
 */
export const buildWhatsAppOrderMessage = ({
  customer,
  items,
  grandTotal,
  subtotal,
  logistics = null,
  finalTotal,
  deliveryAddress = '',
  locationLink = '',
  deliveryNotes = ''
}) => {
  const customerName = customer?.name?.trim() || 'Valued Customer';
  const customerPhone = customer?.phone?.trim() || '';
  const cleanAddress = deliveryAddress ? deliveryAddress.trim() : '';

  const headerLines = [
    'Y.N.K PICKLES – NEW ORDER',
    '',
    `Customer: ${customerName}`,
    `Phone: ${customerPhone}`
  ];

  if (cleanAddress) {
    headerLines.push(`Address: ${cleanAddress}`);
  }

  const itemsList = (items || [])
    .map((item, index) => {
      const name = item.productName || item.product?.name || 'Pickle Item';
      const packSize = item.packSize || item.packLabel || item.product?.priceBasisUnit || '';
      const numberOfPacks = Number(item.numberOfPacks ?? item.packs ?? item.quantity ?? 1);
      const pricePerPack =
        item.pricePerPack !== undefined
          ? Number(item.pricePerPack)
          : item.packPrice !== undefined
          ? Number(item.packPrice)
          : Number(item.product?.price || 0);
      const itemSubtotal =
        item.subtotal !== undefined
          ? Number(item.subtotal)
          : Math.round(pricePerPack * numberOfPacks * 100) / 100;

      return [
        `${index + 1}. ${name}`,
        `   Pack Size: ${packSize}`,
        `   Number of Packs: ${numberOfPacks}`,
        `   Price Per Pack: ${formatCurrency(pricePerPack)}`,
        `   Subtotal: ${formatCurrency(itemSubtotal)}`
      ].join('\n');
    })
    .join('\n\n');

  const itemsSubtotalVal =
    subtotal !== undefined ? Number(subtotal) : Number(grandTotal);

  const isInsideTanuku = Boolean(logistics && logistics.isInside === true);
  const deliveryChargeLine = isInsideTanuku
    ? 'Delivery Charges: FREE DELIVERY (Inside Tanuku Circle)'
    : 'Delivery Charges: To be communicated by the store';

  const totalSection = [
    '',
    `Product Subtotal: ${formatCurrency(itemsSubtotalVal)}`,
    deliveryChargeLine,
    ...(isInsideTanuku
      ? []
      : [
          'Note: Additional delivery charges may apply for deliveries outside Tanuku. The final delivery charges will be communicated to you by the store.'
        ])
  ].join('\n');

  let locationSection = '';
  if (
    locationLink &&
    typeof locationLink === 'string' &&
    locationLink.startsWith('https://www.google.com/maps')
  ) {
    locationSection = `\nLocation Map: ${locationLink}`;
  }

  let notesSection = '';
  if (deliveryNotes && deliveryNotes.trim()) {
    notesSection = `\nNotes: ${deliveryNotes.trim()}`;
  }

  return `${headerLines.join('\n')}\n\nOrder Details:\n${itemsList}\n${totalSection}${locationSection}${notesSection}\n\nPlease confirm availability and delivery details. Thank you!`;
};

/**
 * Normalizes a WhatsApp destination phone number to strict international E.164 digits
 * (no '+', spaces, hyphens, or leading zeros; defaults 10-digit Indian numbers to '91...').
 */
export const normalizeWhatsAppNumber = (destinationNumber) => {
  if (!destinationNumber) return null;

  const digits = String(destinationNumber).replace(/\D/g, '').replace(/^0+/, '');
  if (!digits || /^0+$/.test(digits)) return null;

  if (digits.length === 10 && /^[6-9]\d{9}$/.test(digits)) {
    return `91${digits}`;
  }

  if (digits.length < 10 || digits.length > 15) {
    return null;
  }

  return digits;
};

/**
 * Normalizes destination number and creates official click-to-chat URL
 */
export const createWhatsAppUrl = (destinationNumber, message) => {
  const cleanNumber = normalizeWhatsAppNumber(destinationNumber);
  if (!cleanNumber) return null;

  const encodedMessage = encodeURIComponent(message || '');
  return `https://wa.me/${cleanNumber}?text=${encodedMessage}`;
};

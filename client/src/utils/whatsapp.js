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

  let totalSection = '';
  if (logistics) {
    const itemsSubtotalVal = subtotal !== undefined ? subtotal : grandTotal;
    const computedFinalTotal =
      finalTotal !== undefined
        ? finalTotal
        : itemsSubtotalVal + (logistics.logisticsCharge || 0);

    let logisticsLine = '';
    if (logistics.isInside) {
      logisticsLine = 'Delivery / Logistics: FREE DELIVERY (Inside Tanuku Circle)';
    } else {
      const dist = logistics.distanceKm ?? 0;
      const rate = logistics.ratePerKm ?? 10;
      const charge = logistics.logisticsCharge ?? Math.round(dist * rate);
      logisticsLine = `Delivery / Logistics: ${formatCurrency(charge)} (${dist} km road distance outside Tanuku Circle @ ₹${rate}/km)`;
    }

    totalSection = [
      '',
      `Items Subtotal: ${formatCurrency(itemsSubtotalVal)}`,
      logisticsLine,
      `Grand Total: ${formatCurrency(computedFinalTotal)}`
    ].join('\n');
  } else {
    totalSection = `\nGrand Total: ${formatCurrency(grandTotal)}`;
  }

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
 * Normalizes destination number and creates official click-to-chat URL
 */
export const createWhatsAppUrl = (destinationNumber, message) => {
  if (!destinationNumber) return null;

  // Clean to digits only, no '+' or spaces or hyphens
  const cleanNumber = String(destinationNumber).replace(/\D/g, '');
  if (!cleanNumber) return null;

  const encodedMessage = encodeURIComponent(message);
  return `https://wa.me/${cleanNumber}?text=${encodedMessage}`;
};

import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ShoppingBag, Menu, X, Store } from 'lucide-react';
import { useCart } from '../../context/CartContext.jsx';
import { formatCurrency } from '../../utils/pricing.js';

export const Navbar = () => {
  const { itemCount, grandTotal } = useCart();
  const location = useLocation();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const isActive = (path) => location.pathname === path;

  return (
    <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b border-cream-200 shadow-2xs">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
        {/* Brand Logo */}
        <Link to="/" className="flex items-center gap-2.5 group shrink-0">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-mango-400 via-mango-500 to-mango-600 flex items-center justify-center text-white shadow-sm group-hover:scale-105 transition-transform">
            <span className="font-display font-black text-lg tracking-wider">YNK</span>
          </div>
          <div>
            <div className="font-display font-black text-lg tracking-tight text-gray-900 group-hover:text-mango-600 transition-colors">
              YNK Pickles
            </div>
            <div className="text-[10px] uppercase tracking-widest text-olive-700 font-bold -mt-1">
              Authentic & Homemade
            </div>
          </div>
        </Link>

        {/* Desktop Navigation */}
        <nav className="hidden md:flex items-center gap-4 text-sm font-medium">
          <Link
            to="/"
            className={`flex items-center gap-2 px-3.5 py-1.5 rounded-xl transition duration-200 ${
              isActive('/')
                ? 'bg-amber-100/70 text-mango-700 font-bold border border-amber-300/60 shadow-2xs'
                : 'text-gray-700 hover:text-gray-950 hover:bg-cream-100 font-medium'
            }`}
          >
            <Store className={`w-4 h-4 ${isActive('/') ? 'text-mango-600' : 'text-gray-500'}`} />
            <span>Marketplace</span>
          </Link>
        </nav>

        {/* Right Highlighted Cart Control */}
        <div className="flex items-center gap-2 sm:gap-2.5">
          {/* Prominent Highlighted Cart Button with Live Pack Badge */}
          <Link
            to="/cart"
            className={`relative flex items-center gap-2 px-4 py-2 rounded-xl transition duration-200 ${
              isActive('/cart') || isActive('/checkout')
                ? 'bg-olive-800 text-white font-bold shadow-md ring-2 ring-olive-200'
                : itemCount > 0
                ? 'bg-gradient-to-r from-mango-500 to-mango-600 hover:from-mango-600 hover:to-mango-700 text-white font-extrabold shadow-md ring-2 ring-amber-200'
                : 'bg-amber-50 hover:bg-amber-100 text-mango-800 font-bold border border-amber-300/80 shadow-xs'
            }`}
            aria-label="Shopping Cart"
          >
            <ShoppingBag className="w-4 h-4 shrink-0" />
            <span className="text-xs font-extrabold tracking-wide">Cart</span>
            {itemCount > 0 && (
              <span className="hidden md:inline text-[11px] opacity-95 font-bold">
                • {formatCurrency(grandTotal)}
              </span>
            )}
            <span
              data-testid="cart-badge"
              className={`font-black text-[11px] min-w-[22px] h-5 px-1.5 inline-flex items-center justify-center rounded-full shadow-xs ${
                isActive('/cart') || isActive('/checkout')
                  ? 'bg-amber-400 text-stone-950'
                  : itemCount > 0
                  ? 'bg-white text-mango-700'
                  : 'bg-mango-600 text-white'
              }`}
            >
              {itemCount}
            </span>
          </Link>

          {/* Mobile Menu Hamburger */}
          <button
            type="button"
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            className="md:hidden p-2 text-gray-700 hover:bg-cream-100 rounded-xl"
            aria-label="Toggle menu"
          >
            {mobileMenuOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
          </button>
        </div>
      </div>

      {/* Mobile Dropdown Menu */}
      {mobileMenuOpen && (
        <div className="md:hidden border-t border-cream-200 bg-white px-4 pt-3 pb-4 space-y-2 animate-in slide-in-from-top-2 shadow-lg">
          <Link
            to="/"
            onClick={() => setMobileMenuOpen(false)}
            className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm font-bold ${
              isActive('/')
                ? 'bg-amber-100 text-mango-700 border border-amber-300'
                : 'text-gray-700 hover:bg-cream-100'
            }`}
          >
            <Store className="w-4 h-4 text-mango-600" />
            <span>Marketplace</span>
          </Link>

          <Link
            to="/cart"
            onClick={() => setMobileMenuOpen(false)}
            className={`flex items-center justify-between px-3 py-2.5 rounded-xl text-sm font-bold ${
              isActive('/cart') || isActive('/checkout')
                ? 'bg-olive-800 text-white'
                : itemCount > 0
                ? 'bg-amber-50 text-mango-800 border border-amber-200 hover:bg-amber-100'
                : 'bg-cream-100 text-gray-800 hover:bg-cream-200'
            }`}
          >
            <div className="flex items-center gap-2.5">
              <ShoppingBag
                className={`w-4 h-4 ${
                  isActive('/cart') || isActive('/checkout') ? 'text-white' : 'text-mango-600'
                }`}
              />
              <span>
                Shopping Cart{itemCount > 0 ? ` • ${formatCurrency(grandTotal)}` : ''}
              </span>
            </div>
            <span
              className={`font-black text-xs px-2.5 py-0.5 rounded-full ${
                isActive('/cart') || isActive('/checkout')
                  ? 'bg-amber-400 text-stone-950'
                  : 'bg-mango-600 text-white'
              }`}
            >
              {itemCount} {itemCount === 1 ? 'pack' : 'packs'}
            </span>
          </Link>
        </div>
      )}
    </header>
  );
};

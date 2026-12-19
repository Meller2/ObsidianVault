import React from 'react';
import { Link } from 'react-router-dom';

/**
 * The ObsidianVault logo shown above the auth cards.
 */
const Logo: React.FC = () => (
  <Link to="/">
    <div className="text-5xl font-bold text-gray-900 dark:text-white mb-4 flex items-center mt-12 lg:mt-0">
      <div className="w-16 h-16 mr-3 rounded-2xl bg-black border border-white/15 flex items-center justify-center shadow-lg">
        <img src={`${import.meta.env.BASE_URL}img/logo-cropped.png`} alt="ObsidianVault" className="w-12 h-12 object-contain" />
      </div>
      <span className="relative inline-flex flex-wrap items-center">
        ObsidianVault
      </span>
    </div>
  </Link>
);

export default Logo;

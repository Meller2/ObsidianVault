import React from 'react';

import { LOGO_MARK_PATHS } from '@/utils/constants/logo';

type LogoProps = {
  className?: string;
  width?: number;
  height?: number;
  showText?: boolean;
  color?: string;
}

/**
 * ObsidianVault faceted crystal keyhole logo component.
 */
const Logo: React.FC<LogoProps> = ({
  className = '',
  width = 200,
  height = 50,
  showText = true,
  color = 'currentColor'
}) => {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      xmlSpace="preserve"
      version="1.1"
      viewBox={showText ? '0 0 2150 500' : '0 0 500 500'}
      width={width}
      height={height}
      className={className}
    >
      {/* Faceted crystal keyhole mark */}
      {LOGO_MARK_PATHS.map((p, index) => (
        <path key={index} d={p.d} fill={p.fill} />
      ))}

      {/* Wordmark - only show if showText is true */}
      {showText && (
        <text
          x="520"
          y="348"
          fontFamily="Arial, Helvetica, sans-serif"
          fontWeight="700"
          fontSize="260"
          letterSpacing="-6"
          fill={color}
        >
          ObsidianVault
        </text>
      )}
    </svg>
  );
};

export default Logo;

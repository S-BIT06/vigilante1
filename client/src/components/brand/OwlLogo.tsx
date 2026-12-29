import React from 'react';

/** The owl: with spread wings where it has room, the head alone where it is small. It has a version for each look. */
export const OwlLogo: React.FC<{ part: 'head' | 'wings'; className?: string }> = ({ part, className = '' }) => (
  <>
    <img src={`/brand/${part}-dark.svg`} alt="" className={`for-dark ${className}`} />
    <img src={`/brand/${part}-light.svg`} alt="" className={`for-light ${className}`} />
  </>
);

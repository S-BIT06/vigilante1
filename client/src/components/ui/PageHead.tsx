import React from 'react';
import { Rise } from './Rise';

/** The top of a page: what it is, a line about it, and what can be done here. */
export const PageHead: React.FC<{ title: string; text?: React.ReactNode; children?: React.ReactNode }> = ({ title, text, children }) => (
  <header className="mb-9">
    <h1 className="page-title">
      <Rise text={title} />
    </h1>
    {(text || children) && (
      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-12 gap-y-4">
        <p className="max-w-[80ch] flex-[1_1_380px] text-[17px] text-soft sm:text-[19px]">{text}</p>
        {children && <div className="flex flex-wrap gap-3">{children}</div>}
      </div>
    )}
  </header>
);

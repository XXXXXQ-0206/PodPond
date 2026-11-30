import type { ButtonHTMLAttributes, ReactNode } from 'react';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'quiet' | 'danger';
  icon?: ReactNode;
}

export function Button({ variant = 'quiet', icon, className = '', children, ...props }: ButtonProps) {
  return <button {...props} className={`toolbar-button ${variant} ${className}`}>{icon}{children}</button>;
}

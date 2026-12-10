import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

/** shadcn-vue 类名合并（clsx + tailwind-merge，冲突类后者胜）。 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

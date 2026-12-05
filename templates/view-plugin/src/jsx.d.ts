import type * as React from 'react';

// 经典 JSX 模式下的全局命名空间；React 19 只提供 React.JSX。
declare global {
  namespace JSX {
    type Element = React.ReactNode;
    type IntrinsicElements = React.JSX.IntrinsicElements;
    interface ElementChildrenAttribute {
      children: unknown;
    }
  }
}

export {};

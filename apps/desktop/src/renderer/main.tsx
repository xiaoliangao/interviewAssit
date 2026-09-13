import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { applyTheme, readTheme } from './Theme.js';
import './styles.css';

// 在挂载之前先把主题盖上：等 React 渲染完再切，深色用户会先被闪一下白屏。
applyTheme(readTheme());

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

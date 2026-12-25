/**
 * Imported FIRST by main.tsx: the adapter is in place before any module of the editor runs, so nothing can make a request around it
 * (an `axios.create()` copies the defaults at the moment it is made).
 */
import axios from 'axios';
import { createBridge, nativeSender } from './bridge';

export const bridge = createBridge({ send: () => nativeSender(window) });
axios.defaults.adapter = bridge.adapter;

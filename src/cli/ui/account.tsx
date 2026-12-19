import React from 'react';
import {Box, Text} from 'ink';
import {accountText} from '../../factory/account.js';
import type {AccountWindows} from '../../runtime/bridge.js';
import {textStyle} from './theme.js';

/** The run waits here before a call that could be cut off by the account's own limit. */
export function AccountQuestion({windows, noColor}: {windows: AccountWindows; noColor: boolean}) {
  return <Box flexDirection="column" marginY={1}>
    <Text bold {...textStyle('warning', noColor)}>Start the next paid call?</Text>
    <Text>Claude {accountText(windows)}.</Text>
    <Box marginTop={1}><Text>If the account reaches its limit during a call, that call stops there and Claude is unavailable until the reset. Waiting here does not use up the run's time. You are asked only once per run.</Text></Box>
  </Box>;
}

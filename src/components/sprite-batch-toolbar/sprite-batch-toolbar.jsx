import PropTypes from 'prop-types';
import React from 'react';
import {FormattedMessage} from 'react-intl';
import classNames from 'classnames';

import styles from './sprite-batch-toolbar.css';

const SpriteBatchToolbar = ({
    active,
    count,
    totalCount,
    onToggleActive,
    onSelectAll,
    onClear,
    onDelete,
    onShow,
    onHide
}) => (
    <div className={classNames(styles.toolbar, {[styles.active]: active})}>
        {active ? (
            <React.Fragment>
                <span className={styles.count}>
                    <FormattedMessage
                        defaultMessage="{count} selected"
                        description="Number of sprites selected in multi-select mode"
                        id="mw.spriteSelector.selectedCount"
                        values={{count}}
                    />
                </span>
                <button
                    className={styles.button}
                    disabled={count === totalCount}
                    onClick={onSelectAll}
                >
                    <FormattedMessage
                        defaultMessage="All"
                        description="Select all sprites"
                        id="mw.spriteSelector.selectAll"
                    />
                </button>
                <button
                    className={styles.button}
                    disabled={count === 0}
                    onClick={onClear}
                >
                    <FormattedMessage
                        defaultMessage="Clear"
                        description="Clear sprite selection"
                        id="mw.spriteSelector.clearSelection"
                    />
                </button>
                <button
                    className={styles.button}
                    disabled={count === 0}
                    onClick={onShow}
                >
                    <FormattedMessage
                        defaultMessage="Show"
                        description="Show selected sprites"
                        id="mw.spriteSelector.batchShow"
                    />
                </button>
                <button
                    className={styles.button}
                    disabled={count === 0}
                    onClick={onHide}
                >
                    <FormattedMessage
                        defaultMessage="Hide"
                        description="Hide selected sprites"
                        id="mw.spriteSelector.batchHide"
                    />
                </button>
                <button
                    className={classNames(styles.button, styles.danger)}
                    disabled={count === 0}
                    onClick={onDelete}
                >
                    <FormattedMessage
                        defaultMessage="Delete"
                        description="Delete selected sprites"
                        id="mw.spriteSelector.batchDelete"
                    />
                </button>
                <button
                    className={classNames(styles.button, styles.exit)}
                    onClick={onToggleActive}
                >
                    <FormattedMessage
                        defaultMessage="Done"
                        description="Exit multi-select mode"
                        id="mw.spriteSelector.exitMultiSelect"
                    />
                </button>
            </React.Fragment>
        ) : (
            <button
                className={classNames(styles.button, styles.toggle)}
                onClick={onToggleActive}
            >
                <FormattedMessage
                    defaultMessage="Multi-select"
                    description="Enter sprite multi-select mode"
                    id="mw.spriteSelector.multiSelect"
                />
            </button>
        )}
    </div>
);

SpriteBatchToolbar.propTypes = {
    active: PropTypes.bool.isRequired,
    count: PropTypes.number.isRequired,
    totalCount: PropTypes.number.isRequired,
    onClear: PropTypes.func.isRequired,
    onDelete: PropTypes.func.isRequired,
    onHide: PropTypes.func.isRequired,
    onSelectAll: PropTypes.func.isRequired,
    onShow: PropTypes.func.isRequired,
    onToggleActive: PropTypes.func.isRequired
};

export default SpriteBatchToolbar;

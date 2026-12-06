import {defineMessages, FormattedMessage, intlShape, injectIntl} from 'react-intl';
import PropTypes from 'prop-types';
import React from 'react';
import Modal from '../../containers/windowed-modal.jsx';
import styles from './simple-dialog.css';

const messages = defineMessages({
    ok: {
        defaultMessage: 'OK',
        description: 'Button to confirm simple dialog',
        id: 'tw.simpleDialog.ok'
    },
    cancel: {
        defaultMessage: 'Cancel',
        description: 'Button to cancel simple dialog',
        id: 'tw.simpleDialog.cancel'
    }
});

class SimpleDialogComponent extends React.Component {
    constructor (props) {
        super(props);
        this.state = {
            inputValue: props.defaultValue || '',
            formValue2: props.defaultValue2 || ''
        };
    }

    componentDidMount () {
        if (this.inputRef) {
            this.inputRef.focus();
            this.inputRef.select();
        }
    }

    handleInputChange = e => {
        this.setState({inputValue: e.target.value});
    };

    handleInput2Change = e => {
        this.setState({formValue2: e.target.value});
    };

    handleKeyPress = e => {
        if (e.key === 'Enter' && this.props.onOk) {
            if (this.props.type === 'form') {
                this.props.onOk(this.state.inputValue, this.state.formValue2);
            } else {
                this.props.onOk(this.state.inputValue);
            }
        } else if (e.key === 'Escape') {
            this.props.onCancel();
        }
    };

    render () {
        const {type, title, message, intl} = this.props;
        const isPrompt = type === 'prompt';
        const isConfirm = type === 'confirm';
        const isForm = type === 'form';

        return (
            <Modal
                className={styles.modalContent}
                onRequestClose={this.props.onCancel}
                contentLabel={title}
                id="simpleDialog"
                role="dialog"
                aria-modal="true"
                aria-labelledby="simpleDialog-title"
                width={400}
                minHeight={isForm ? 220 : 180}
                maxHeight={isForm ? 300 : 250}
                resizable={false}
            >
                <div className={styles.body}>
                    <p
                        id="simpleDialog-title"
                        className={styles.message}
                        role="alert"
                    >
                        {message}
                    </p>

                    {isPrompt && (
                        <input
                            ref={ref => {
                                this.inputRef = ref;
                            }}
                            className={styles.input}
                            type="text"
                            value={this.state.inputValue}
                            onChange={this.handleInputChange}
                            onKeyPress={this.handleKeyPress}
                            aria-label={typeof message === 'string' ? message : 'Input'}
                        />
                    )}

                    {isForm && (
                        <>
                            <label className={styles.formLabel}>
                                <FormattedMessage
                                    defaultMessage="Bookmark name:"
                                    description="Label for bookmark name field"
                                    id="tw.workspaceBookmarks.namePrompt"
                                />
                            </label>
                            <input
                                ref={ref => {
                                    this.inputRef = ref;
                                }}
                                className={styles.input}
                                type="text"
                                value={this.state.inputValue}
                                onChange={this.handleInputChange}
                                onKeyPress={this.handleKeyPress}
                                aria-label={intl.formatMessage({id: 'tw.workspaceBookmarks.namePrompt', defaultMessage: 'Bookmark name:'})}
                            />
                            <label className={styles.formLabel}>
                                <FormattedMessage
                                    defaultMessage="Category:"
                                    description="Label for bookmark category field"
                                    id="tw.workspaceBookmarks.categoryLabel"
                                />
                            </label>
                            <select
                                className={styles.select}
                                value={this.state.formValue2}
                                onChange={this.handleInput2Change}
                                onKeyPress={this.handleKeyPress}
                                aria-label={intl.formatMessage({id: 'tw.workspaceBookmarks.categoryLabel', defaultMessage: 'Category:'})}
                            >
                                {(this.props.categoryOptions || []).map(opt => (
                                    <option key={opt} value={opt}>{opt}</option>
                                ))}
                            </select>
                        </>
                    )}

                    <div
                        className={styles.buttonRow}
                        role="group"
                        aria-label="Dialog actions"
                    >
                        {(isConfirm || isPrompt || isForm) && (
                            <button
                                className={styles.cancelButton}
                                onClick={this.props.onCancel}
                                type="button"
                            >
                                <FormattedMessage {...messages.cancel} />
                            </button>
                        )}
                        <button
                            className={styles.okButton}
                            onClick={() => {
                                if (isForm) {
                                    this.props.onOk(this.state.inputValue, this.state.formValue2);
                                } else {
                                    this.props.onOk(this.state.inputValue);
                                }
                            }}
                            type="button"
                        >
                            <FormattedMessage {...messages.ok} />
                        </button>
                    </div>
                </div>
            </Modal>
        );
    }
}

SimpleDialogComponent.propTypes = {
    intl: intlShape,
    type: PropTypes.oneOf(['alert', 'confirm', 'prompt', 'form']).isRequired,
    title: PropTypes.string.isRequired,
    message: PropTypes.node.isRequired,
    defaultValue: PropTypes.string,
    defaultValue2: PropTypes.string,
    categoryOptions: PropTypes.arrayOf(PropTypes.string),
    onOk: PropTypes.func.isRequired,
    onCancel: PropTypes.func.isRequired
};

export default injectIntl(SimpleDialogComponent);

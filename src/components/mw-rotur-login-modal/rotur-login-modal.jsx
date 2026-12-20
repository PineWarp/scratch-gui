import {defineMessages, FormattedMessage, injectIntl, intlShape} from 'react-intl';
import PropTypes from 'prop-types';
import React from 'react';
import {connect} from 'react-redux';
import {Activity, Cloud, GitBranch, Users} from 'lucide-react';

import Modal from '../../containers/windowed-modal.jsx';
import Box from '../box/box.jsx';
import {getRoturSessionApi} from '../../lib/rotur/session-api.js';
import styles from './rotur-login-modal.css';

const messages = defineMessages({
    title: {
        defaultMessage: 'Sign in with BugIDE Accounts',
        description: 'Title of BugIDE Accounts login modal',
        id: 'mw.roturLogin.title'
    },
    infoTitle: {
        defaultMessage: 'BugIDE Accounts in BugIDE',
        description: 'Title of BugIDE Accounts info modal when signed in',
        id: 'mw.roturLogin.infoTitle'
    }
});

const FEATURES = [
    {
        icon: Activity,
        title: (
            <FormattedMessage
                defaultMessage="Show what you're editing"
                description="BugIDE Accounts login feature title"
                id="mw.roturLogin.feature.activity.title"
            />
        ),
        description: (
            <FormattedMessage
                defaultMessage="Share BugIDE activity on your BugIDE Accounts profile."
                description="BugIDE Accounts login feature description"
                id="mw.roturLogin.feature.activity.desc"
            />
        )
    },
    {
        icon: Cloud,
        title: (
            <FormattedMessage
                defaultMessage="Cloud themes and settings"
                description="BugIDE Accounts login feature title"
                id="mw.roturLogin.feature.cloud.title"
            />
        ),
        description: (
            <FormattedMessage
                defaultMessage="Sync themes and settings across devices when signed in."
                description="BugIDE Accounts login feature description"
                id="mw.roturLogin.feature.cloud.desc"
            />
        )
    },
    {
        icon: GitBranch,
        title: (
            <FormattedMessage
                defaultMessage="BugIDE Git in the Git window"
                description="BugIDE Accounts login feature title"
                id="mw.roturLogin.feature.git.title"
            />
        ),
        description: (
            <FormattedMessage
                defaultMessage="Create repos on git.bilup.org, push your project, and clone others."
                description="BugIDE Accounts login feature description"
                id="mw.roturLogin.feature.git.desc"
            />
        )
    }
];

const COMING_SOON = [
    {
        icon: Users,
        title: (
            <FormattedMessage
                defaultMessage="Friends and collab invites"
                description="Upcoming BugIDE Accounts feature title"
                id="mw.roturLogin.coming.friends.title"
            />
        ),
        description: (
            <FormattedMessage
                defaultMessage="See online friends on BugIDE and invite them to collab."
                description="Upcoming BugIDE Accounts feature description"
                id="mw.roturLogin.coming.friends.desc"
            />
        )
    }
];

const FeatureRow = ({icon: Icon, title, description, comingSoon}) => (
    <li className={comingSoon ? styles.featureComing : styles.feature}>
        <div className={styles.featureIcon}>
            <Icon />
        </div>
        <div className={styles.featureText}>
            <p className={styles.featureTitle}>{title}</p>
            <p className={styles.featureDesc}>{description}</p>
        </div>
    </li>
);

FeatureRow.propTypes = {
    icon: PropTypes.elementType.isRequired,
    title: PropTypes.node.isRequired,
    description: PropTypes.node.isRequired,
    comingSoon: PropTypes.bool
};

class RoturLoginModal extends React.Component {
    constructor (props) {
        super(props);
        this.state = {
            busy: false,
            localError: null
        };
        this.handleLogin = this.handleLogin.bind(this);
    }

    async handleLogin () {
        if (this.state.busy) return;
        this.setState({busy: true, localError: null});
        try {
            const api = getRoturSessionApi();
            if (!api || typeof api.login !== 'function') {
                throw new Error('BugIDE Accounts session is not ready yet. Try again in a moment.');
            }
            await api.login();
        } catch (error) {
            const message = error && error.message ? error.message : String(error);
            this.setState({localError: message});
        } finally {
            this.setState({busy: false});
        }
    }

    render () {
        const error = this.state.localError || this.props.error;
        const busy = this.state.busy || this.props.status === 'logging-in';
        const loggedIn = Boolean(this.props.username);

        return (
            <Modal
                className={styles.modalContent}
                contentLabel={this.props.intl.formatMessage(loggedIn ? messages.infoTitle : messages.title)}
                headerClassName={styles.header}
                id="roturLoginModal"
                onRequestClose={this.props.onRequestClose}
                resizable
                maximizable={false}
                width={440}
                height={480}
                minHeight={320}
                minWidth={320}
            >
                <Box className={styles.body}>
                    <div className={styles.hero}>
                        <img
                            alt=""
                            className={styles.logo}
                            draggable={false}
                            src="https://accounts.bilup.org/logo.png"
                        />
                        <div className={styles.heroText}>
                            <h2 className={styles.title}>
                                {loggedIn ? (
                                    <FormattedMessage
                                        defaultMessage="BugIDE Accounts in BugIDE"
                                        description="Headline in BugIDE Accounts info modal when signed in"
                                        id="mw.roturLogin.infoHeadline"
                                    />
                                ) : (
                                    <FormattedMessage
                                        defaultMessage="Connect BugIDE to BugIDE Accounts"
                                        description="Headline in BugIDE Accounts login modal"
                                        id="mw.roturLogin.headline"
                                    />
                                )}
                            </h2>
                            <p className={styles.subtitle}>
                                {loggedIn ? (
                                    <FormattedMessage
                                        // eslint-disable-next-line max-len
                                        defaultMessage="You're signed in as {username}. Here's what your account enables."
                                        description="Subtitle in BugIDE Accounts info modal when signed in"
                                        id="mw.roturLogin.infoSubtitle"
                                        values={{username: this.props.username}}
                                    />
                                ) : (
                                    <FormattedMessage
                                        // eslint-disable-next-line max-len
                                        defaultMessage="Sign in for presence, your profile picture, and cloud sync of themes and settings."
                                        description="Subtitle in BugIDE Accounts login modal"
                                        id="mw.roturLogin.subtitle"
                                    />
                                )}
                            </p>
                        </div>
                    </div>

                    <p className={styles.sectionLabel}>
                        <FormattedMessage
                            defaultMessage="What you unlock"
                            description="Section label listing BugIDE Accounts login benefits"
                            id="mw.roturLogin.unlocks"
                        />
                    </p>

                    <ul className={styles.featureList}>
                        {FEATURES.map((feature, index) => (
                            <FeatureRow
                                key={`feature-${index}`}
                                icon={feature.icon}
                                title={feature.title}
                                description={feature.description}
                            />
                        ))}
                    </ul>

                    <p className={styles.sectionLabel}>
                        <FormattedMessage
                            defaultMessage="Coming soon"
                            description="Section label for planned BugIDE Accounts features"
                            id="mw.roturLogin.comingSoon"
                        />
                    </p>

                    <ul className={styles.featureList}>
                        {COMING_SOON.map((feature, index) => (
                            <FeatureRow
                                key={`coming-${index}`}
                                icon={feature.icon}
                                title={feature.title}
                                description={feature.description}
                                comingSoon
                            />
                        ))}
                    </ul>

                    {error ? (
                        <p className={styles.error}>{error}</p>
                    ) : null}

                    <div className={styles.actions}>
                        {loggedIn ? (
                            <button
                                className={`${styles.button} ${styles.primary}`}
                                onClick={this.props.onRequestClose}
                                type="button"
                            >
                                <FormattedMessage
                                    defaultMessage="Close"
                                    description="Close button on BugIDE Accounts info modal"
                                    id="mw.roturLogin.close"
                                />
                            </button>
                        ) : (
                            <React.Fragment>
                                <button
                                    className={`${styles.button} ${styles.secondary}`}
                                    onClick={this.props.onRequestClose}
                                    type="button"
                                >
                                    <FormattedMessage
                                        defaultMessage="Not now"
                                        description="Cancel button on BugIDE Accounts login modal"
                                        id="mw.roturLogin.notNow"
                                    />
                                </button>
                                <button
                                    className={`${styles.button} ${styles.primary}`}
                                    disabled={busy}
                                    onClick={this.handleLogin}
                                    type="button"
                                >
                                    {busy ? (
                                        <FormattedMessage
                                            defaultMessage="Opening BugIDE Accounts..."
                                            description="Loading state for BugIDE Accounts login button"
                                            id="mw.roturLogin.opening"
                                        />
                                    ) : (
                                        <FormattedMessage
                                            defaultMessage="Continue with BugIDE Accounts"
                                            description="Primary button to start BugIDE Accounts OAuth login"
                                            id="mw.roturLogin.continue"
                                        />
                                    )}
                                </button>
                            </React.Fragment>
                        )}
                    </div>

                    <p className={styles.footnote}>
                        <FormattedMessage
                            // eslint-disable-next-line max-len
                            defaultMessage="Secure sign-in on {link}. Your account powers presence, cloud sync, and BugIDE Git."
                            description="Privacy footnote under BugIDE Accounts login"
                            id="mw.roturLogin.footnote"
                            values={{
                                link: (
                                    <a
                                        href="https://accounts.bilup.org"
                                        rel="noopener noreferrer"
                                        target="_blank"
                                    >
                                        accounts.bilup.org
                                    </a>
                                )
                            }}
                        />
                    </p>
                </Box>
            </Modal>
        );
    }
}

RoturLoginModal.propTypes = {
    error: PropTypes.string,
    intl: intlShape,
    onRequestClose: PropTypes.func.isRequired,
    status: PropTypes.string,
    username: PropTypes.string
};

const mapStateToProps = state => ({
    error: state.scratchGui.rotur.error,
    status: state.scratchGui.rotur.status,
    username: state.scratchGui.rotur.username
});

export default injectIntl(connect(mapStateToProps)(RoturLoginModal));

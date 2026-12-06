import bindAll from 'lodash.bindall';
import PropTypes from 'prop-types';
import React from 'react';
import {connect} from 'react-redux';

import {setRestore} from '../reducers/restore-deletion';
import {
    setMultiSelectActive,
    setMultiSelectIds,
    clearMultiSelect
} from '../reducers/sprite-multi-select';
import SpriteBatchToolbarComponent from '../components/sprite-batch-toolbar/sprite-batch-toolbar.jsx';

class SpriteBatchToolbar extends React.Component {
    constructor (props) {
        super(props);
        bindAll(this, [
            'handleToggleActive',
            'handleSelectAll',
            'handleClear',
            'handleDelete',
            'handleShow',
            'handleHide'
        ]);
    }
    handleToggleActive () {
        this.props.onSetActive(!this.props.active);
    }
    handleSelectAll () {
        this.props.onSetIds(Object.keys(this.props.sprites));
    }
    handleClear () {
        this.props.onClear();
    }
    handleShow () {
        this.setVisibility(true);
    }
    handleHide () {
        this.setVisibility(false);
    }
    setVisibility (visible) {
        const vm = this.props.vm;
        if (!vm) return;
        this.props.ids.forEach(id => {
            const target = vm.runtime.getTargetById(id);
            // setVisible 内部已守卫舞台与重复值，这里再确认是角色
            if (target && target.isSprite()) {
                target.setVisible(visible);
            }
        });
    }
    handleDelete () {
        const vm = this.props.vm;
        if (!vm) return;
        const restores = [];
        // 复制一份 ids：删除过程中 targets 会变化，逐个按 id 重新查找
        const ids = this.props.ids.slice();
        ids.forEach(id => {
            const target = vm.runtime.getTargetById(id);
            if (!target || !target.isSprite()) return;
            try {
                const restore = vm.deleteSprite(id);
                if (typeof restore === 'function') restores.push(restore);
            } catch (e) {
                // 角色可能已被删除，忽略
            }
        });
        this.props.onClear();
        if (restores.length > 0) {
            // 聚合所有恢复函数，撤销时一次性恢复全部被删角色
            this.props.onUpdateRestore({
                restoreFun: () => Promise.all(restores.map(restore => restore())),
                deletedItem: 'Sprite'
            });
        }
    }
    render () {
        const {sprites, ids} = this.props;
        // 只统计仍存在的角色，避免已删除角色的残留 id 影响计数
        const validCount = ids.filter(id => sprites[id]).length;
        return (
            <SpriteBatchToolbarComponent
                active={this.props.active}
                count={validCount}
                totalCount={Object.keys(sprites).length}
                onClear={this.handleClear}
                onDelete={this.handleDelete}
                onHide={this.handleHide}
                onSelectAll={this.handleSelectAll}
                onShow={this.handleShow}
                onToggleActive={this.handleToggleActive}
            />
        );
    }
}

SpriteBatchToolbar.propTypes = {
    active: PropTypes.bool.isRequired,
    ids: PropTypes.arrayOf(PropTypes.string).isRequired,
    onClear: PropTypes.func.isRequired,
    onSetActive: PropTypes.func.isRequired,
    onSetIds: PropTypes.func.isRequired,
    onUpdateRestore: PropTypes.func.isRequired,
    sprites: PropTypes.objectOf(PropTypes.shape({
        id: PropTypes.string,
        name: PropTypes.string
    })).isRequired,
    vm: PropTypes.shape({
        deleteSprite: PropTypes.func,
        runtime: PropTypes.shape({
            getTargetById: PropTypes.func
        })
    })
};

const mapStateToProps = state => ({
    active: state.scratchGui.spriteMultiSelect.active,
    ids: state.scratchGui.spriteMultiSelect.ids,
    sprites: state.scratchGui.targets.sprites,
    vm: state.scratchGui.vm
});

const mapDispatchToProps = dispatch => ({
    onSetActive: active => dispatch(setMultiSelectActive(active)),
    onSetIds: ids => dispatch(setMultiSelectIds(ids)),
    onClear: () => dispatch(clearMultiSelect()),
    onUpdateRestore: restoreState => dispatch(setRestore(restoreState))
});

export default connect(
    mapStateToProps,
    mapDispatchToProps
)(SpriteBatchToolbar);

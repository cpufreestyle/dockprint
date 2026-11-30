// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.20;

import {IDockprintRegistryV1} from "../packages/protocol/v1/IDockprintRegistryV1.sol";

contract DockprintRegistryV1 is IDockprintRegistryV1 {
    uint256 private constant MAX_PAGE_SIZE = 100;

    struct Registration {
        Status status;
        uint64 registeredAt;
        uint64 registeredBlock;
        uint64 revokedAt;
        uint64 revokedBlock;
    }

    mapping(bytes32 digest => mapping(address publisher => Registration)) private registrations;
    mapping(bytes32 digest => address[]) private publishersByDigest;

    function protocolVersion() external pure override returns (uint256 version) {
        return 1;
    }

    function register(bytes32 digest) external override {
        address publisher = msg.sender;
        Registration storage record = registrations[digest][publisher];
        if (record.status != Status.Absent) revert AlreadyRegistered(publisher, digest);

        uint64 timestamp = uint64(block.timestamp);
        record.status = Status.Active;
        record.registeredAt = timestamp;
        record.registeredBlock = uint64(block.number);
        publishersByDigest[digest].push(publisher);

        emit Registered(publisher, digest, timestamp);
    }

    function revoke(address publisher, bytes32 digest) external override {
        if (msg.sender != publisher) revert UnauthorizedPublisher(msg.sender, publisher);

        Registration storage record = registrations[digest][publisher];
        if (record.status == Status.Absent) revert RegistrationNotFound(publisher, digest);
        if (record.status == Status.Revoked) revert AlreadyRevoked(publisher, digest);

        uint64 timestamp = uint64(block.timestamp);
        record.status = Status.Revoked;
        record.revokedAt = timestamp;
        record.revokedBlock = uint64(block.number);

        emit Revoked(publisher, digest, timestamp);
    }

    function getRegistration(address publisher, bytes32 digest)
        external
        view
        override
        returns (
            Status status,
            uint64 registeredAt,
            uint64 revokedAt,
            uint64 registeredBlock,
            uint64 revokedBlock
        )
    {
        Registration storage record = registrations[digest][publisher];
        return (
            record.status,
            record.registeredAt,
            record.revokedAt,
            record.registeredBlock,
            record.revokedBlock
        );
    }

    function getPublishers(bytes32 digest, uint256 offset, uint256 limit)
        external
        view
        override
        returns (address[] memory publishers, uint256 total)
    {
        if (limit == 0 || limit > MAX_PAGE_SIZE) revert InvalidPageSize(limit);

        address[] storage registered = publishersByDigest[digest];
        total = registered.length;
        if (offset >= total) return (new address[](0), total);

        uint256 remaining = total - offset;
        uint256 pageSize = limit < remaining ? limit : remaining;
        publishers = new address[](pageSize);
        for (uint256 index = 0; index < pageSize; ++index) {
            publishers[index] = registered[offset + index];
        }
    }
}
